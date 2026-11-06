# MusHells
Phaser platform game with an evolving neural-network player.

## Run locally

Install Node.js, then run:

```sh
npm install
npm run dev
```

The game starts in autonomous mode. A population of neural networks learns each
level through repeated attempts, using player movement, the current objective,
and nearby hazards as inputs. The agent collects coins and the matching bone,
then advances through the portal after opening the door.

Training is stochastic and runs in the browser; a level may take multiple
generations to solve. Each level starts a fresh population, and learned weights
are not saved between levels or browser runs. Agents target bones first and
then head for the portal; coins are only a small bonus when collected en route.
Fitness rewards each bone (+100,000), adds a completion bonus (+1,000,000),
rewards coins (+500), and subtracts 1,000 points per second to favor faster
completions. Agents also earn up to 75,000 approach points for each bone or the
portal based on the fraction of distance closed, so getting closer is rewarded
even before an objective is collected or the level is completed. Death and
inactivity also receive penalties.

The AI keeps evolving on a level after individual agents reach its portal. It
advances only after at least 15 generations, with at least 20% of agents
completing in 3 of the last 5 generations, and the best completion times across
at least 8 successful generations out of the last 10 staying within a 5% range.
At convergence, the console logs the fastest solve time and neural-network
weights. Level 7's 40-second challenge timer applies per generation so it does
not end training.
