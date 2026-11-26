# Task: fix the neuroevolution agents (Phaser 3 + TensorFlow.js)

## Context
- Each generation, 100 agents (Player.js) are controlled by tiny TF.js nets (AIManager.js),
  evolved by mutation only (no backprop). BaseLevel.js runs the generation loop,
  fitness (calculateAIFitness) and convergence.
- Goal per level: the best agent opens all doors/bones, collects ALL coins and reaches the
  portal in minimum time. Priority order: finish > coins > speed.
- Symptoms: (1) agents get stuck / plateau for many generations, (2) coins are not
  collected, (3) solutions are slow, and training is declared "converged" on a mediocre run.

## Rules
- Work phase by phase. After each phase: summarize the diff, run >= 30 generations,
  report the metrics from Phase 0, then STOP and wait for my confirmation.
- Do not change the human-controlled path (createPlayer, Player.update(controls)),
  physics constants or level data. Keep diffs small; don't reformat unrelated code.
- Every tunable is a named constant at the top of its file. No magic numbers.
- No tensor leaks: tf.memory().numTensors must stay flat across generations.
- Verify each finding below in the code. If you disagree, say so before changing anything.

## Findings to verify
A. Stuck / plateau
 1. Mutation is only gaussian noise with a fixed sigma of 0.01 on every weight, no crossover.
    The population is [elite] + 99 near-clones of the top 20%, so diversity collapses.
    There is no stagnation handling.
 2. The elite (this.bestModel / this.bestScore) is kept forever based on ONE lucky run.
 3. The evaluation is likely non-deterministic and non-stationary:
    - Moving platforms/spikes/fireballs use a per-object 'Timer' (objMovement) that is
      never reset between generations, so the level has a different phase each generation
      and a solution that worked once may fail next time. (Check the level subclasses.)
    - elapsedTime accumulates wall-clock frame deltas. The AI ticks from a wall-clock
      accumulator, and dash uses scene.time.delayedCall, so timing varies with frame rate.
 4. Progress is measured as straight-line distance to the target (minDist), which is a
    deceptive gradient in a platformer (the route often goes away from the target).
 5. The net has weak sensors: no absolute position, no terrain info, onFloor and onWall are
    merged into one 'jump' flag, nothing about coins.

B. Coins not collected
 1. Coins are never a target and are not in the network inputs, so the net cannot see them.
 2. COIN reward is 500 but the time penalty is 1000/s and the completion bonus is 1,000,000,
    so finishing without coins always beats any coin detour.
 3. Convergence and bestSolution* ignore coins entirely.

C. Slow solutions / premature "MASTERED"
 1. The time penalty applies to non-finishers too, which makes suiciding early attractive.
 2. Convergence = best times within 5% over 10 generations. Since the elite replays the same
    run, this is satisfied by the first decent solution. There is no pressure to optimize time.
 3. Performance: model.predict + dataSync per player per tick, and mutate() builds a full
    new model (with initializers) for every child.

## Phase 0 - Instrumentation (no behavior change)
- Per generation, console.table: generation, best/avg fitness, finished count, success rate,
  best solution time, max coins collected, avg coins of the top 10, diversity (mean L2 distance
  of weights to the population centroid), current mutation sigma, death causes
  (hazard/inactivity/timeout), tf.memory().numTensors, wall time per generation.
- Pass a cause to die() from the lava/spike overlap. Add a DEBUG_AI toggle.

## Phase 1 - Deterministic evaluation
- At the start of every generation, reset all dynamic level state: moving platforms/spikes
  (position, velocity, 'Timer' data), fireballs, anything time-dependent. Store the initial
  state in create(). Call the reset from nextGeneration before players.reset.
- Drive AI decisions from a fixed number of physics steps (listen to the arcade world
  'worldstep' event, decide every AI_STEPS_PER_DECISION = 4) instead of wall-clock
  accumulation. elapsedTime = steps * (1000/60), never wall-clock.
- Make AI dash timing use the same step-based clock (not scene.time.delayedCall).
- Add MAX_EPISODE_SECONDS as a hard cap -> die('timeout').
- Acceptance test: replay the same genome 5 times in a row; solutionTime, coins and score
  must be identical. If not, find and remove the remaining non-determinism.

## Phase 2 - Fitness: finish > coins > speed
- Constants: COIN_REWARD, BONE_REWARD, TIME_PENALTY_PER_SEC, COMPLETION_BONUS,
  ALL_COINS_BONUS, EXPLORATION_REWARD, MAX_EPISODE_SECONDS.
- Time term applies ONLY to finishers: score = COMPLETION_BONUS + ... - elapsed * TIME_PENALTY.
  Non-finishers get no time penalty.
- Enforce by assertion at startup, computing totals from the level's real coins/bones:
  COIN_REWARD > MAX_EPISODE_SECONDS * TIME_PENALTY_PER_SEC (a coin always beats any speed gain)
  COMPLETION_BONUS > totalCoins*COIN_REWARD + totalBones*BONE_REWARD + all progress rewards
  (finishing always beats any non-finisher)
- Anti-stuck: add an exploration reward for visiting new grid cells (CELL_SIZE ~ 48px,
  per-player Set of visited cells, reset on player.reset). A new cell also resets the
  inactivity timer. Keep the distance-progress reward as a secondary signal.

## Phase 3 - Perception
- Move the inline inputs array into one buildInputs(player) function and add:
  nearest UNCOLLECTED coin dx/dy (0,0 when none left), remaining-coins fraction,
  normalized absolute x/y, separate onFloor / onWallLeft / onWallRight,
  and the previous tick's outputs (simple memory).
- Optional: 5-8 short probe sensors for solid tiles ahead/below/above the player.
- Update INPUT_SIZE and the model inputShape. Try hidden layers of 24-32 units.

## Phase 4 - Evolution algorithm
- Genome = flat Float32Array. Helpers: toGenome(model), fromGenome(genome). fromGenome
  builds the model once with createModel + setWeights inside tf.tidy. Do not run
  initializers for every child.
- Selection: tournament (k = 3-5) using the lexicographic key (finished, coins, fitness).
- Crossover: uniform per-gene between two tournament winners.
- Mutation: per-gene probability MUTATION_PROB (~0.1), gaussian with adaptive sigma
  (start ~0.15, decay toward 0.02 while improving, x1.5 up to 0.5 on stagnation).
- Elitism: ELITE_COUNT = 3 copied untouched and RE-EVALUATED every generation. Keep bestEver
  as a genome snapshot (not a live model) so disposal can never break it.
- Fresh blood: RANDOM_IMMIGRANT_FRACTION = 0.1 per generation.
- Stagnation: no improvement of the best key for 8 generations -> sigma up, immigrants 30%;
  for 25 generations -> re-randomize 50% of the population, keeping the elites.

## Phase 5 - Convergence and time optimization
- Pick bestSolution by (coinsCollected desc, solutionTime asc), never by time alone.
- Converged only when ALL are true: bestEver finished with all coins; no improvement in
  (coins, time) for CONVERGENCE_PATIENCE (~30) generations; and the best genome replayed
  REPLAY_RUNS (3) times gives identical results.
- After the first full-coin solution, enter refine mode: smaller sigma, population seeded from
  the solution and its mutants, fewer immigrants, to shave time.
- Log the solution genome as JSON and add loadGenome() to replay it without training.

## Phase 6 - Performance (optional)
- Replace per-player predict + dataSync with a plain JS forward pass over the genome
  (dense, relu, dense, sigmoid). Verify it matches model.predict within 1e-5 on random
  inputs. If you keep TF.js, at least test tf.setBackend('cpu') for this tiny net.
- Add a TRAIN_SPEED fast-forward (several physics steps per frame) behind a constant,
  only if the Phase 1 determinism test still passes.

## Final report
Before/after table: generations to first finish, to first full-coin finish, best time,
success rate per 10 generations, ms per generation, numTensors trend.