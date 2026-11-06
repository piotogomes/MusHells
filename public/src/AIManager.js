import * as tf from '@tensorflow/tfjs';

const MIN_GENERATIONS = 15;
const SUCCESS_WINDOW = 5;
const MIN_SUCCESS_RATE = 0.2;
const MIN_SUCCESSFUL_GENERATIONS = 3;
const SPEED_WINDOW = 10;
const MIN_SPEED_SUCCESSFUL_GENERATIONS = 8;
const SPEED_TOLERANCE = 0.05;

export default class AIManager {
    constructor(scene, popSize) {
        this.scene = scene;
        this.popSize = popSize;
        this.population = []; // Vai guardar as redes neurais
        this.bestModel = null;
        this.bestScore = -Infinity;
        this.generation = 1;
        this.generationSuccessRates = [];
        this.generationBestTimes = [];
        this.bestSolutionTime = Infinity;
        this.bestSolutionScore = -Infinity;
        this.bestSolutionParameters = null;

        // Cria a população inicial
        for (let i = 0; i < this.popSize; i++) {
            this.population.push(this.createModel());
        }
    }

    createModel() {
        const model = tf.sequential();
        // Camada Oculta
        model.add(tf.layers.dense({
            units: 16,
            inputShape: [8],
            activation: 'relu'
        }));

        // Camada de Saída
        model.add(tf.layers.dense({
            units: 6,
            activation: 'sigmoid'
        }));

        return model;
    }

    think(model, inputsArray) {
        // tf.tidy limpa automaticamente os tensores usados aqui dentro
        return tf.tidy(() => {
            // 1. Converte o array JS para Tensor (matriz matemática do TF)
            const inputTensor = tf.tensor2d([inputsArray]);

            // 2. Roda a rede neural
            const outputTensor = model.predict(inputTensor);

            // 3. Extrai os dados do tensor de volta para um Array JS padrão
            const outputs = outputTensor.dataSync();

            return outputs; // Array com 6 números (ex: [0.1, 0.9, 0.4, ...])
        });
    }


    nextGeneration(players) {
        const rankedPlayers = players
            .filter(player => player.brain)
            .sort((left, right) => right.brain.score - left.brain.score);
        if (rankedPlayers.length === 0) return null;

        const successfulPlayers = players.filter(player => Number.isFinite(player.solutionTime));
        const generationBestTime = successfulPlayers.reduce(
            (best, player) => Math.min(best, player.solutionTime),
            Infinity
        );
        this.generationSuccessRates.push(successfulPlayers.length / players.length);
        this.generationBestTimes.push(generationBestTime);
        if (Number.isFinite(generationBestTime)) {
            const fastestPlayer = successfulPlayers.find(player => player.solutionTime === generationBestTime);
            if (generationBestTime < this.bestSolutionTime) {
                this.bestSolutionTime = generationBestTime;
                this.bestSolutionScore = fastestPlayer.brain.score;
                this.bestSolutionParameters = this.serializeModel(fastestPlayer.brain);
            }
        }

        const generationBest = rankedPlayers[0].brain;
        if (generationBest.score > this.bestScore) {
            this.bestModel = generationBest;
            this.bestScore = generationBest.score;
        }

        const convergence = this.getConvergenceStatus();
        if (convergence.converged) {
            return {
                ...convergence,
                generation: this.generation,
                bestSolutionTimeSeconds: this.bestSolutionTime / 1000,
                bestSolutionScore: this.bestSolutionScore,
                modelParameters: this.bestSolutionParameters
            };
        }

        const bestModel = this.bestModel;
        const parentCount = Math.max(1, Math.ceil(rankedPlayers.length * 0.2));
        const parents = [...new Set([
            bestModel,
            ...rankedPlayers.slice(0, parentCount).map(player => player.brain)
        ])];
        const previousPopulation = this.population;
        this.population = [bestModel];

        for (let i = 1; i < this.popSize; i++) {
            const parent = parents[Math.floor(Math.random() * parents.length)];
            this.population.push(this.mutate(parent));
        }

        previousPopulation.forEach(model => {
            if (model !== bestModel) model.dispose();
        });

        players.forEach((player, index) => {
            player.reset(150, 700, this.population[index]);
        });
        this.generation++;
        return { converged: false };
    }

    getConvergenceStatus() {
        const recentSuccessRates = this.generationSuccessRates.slice(-SUCCESS_WINDOW);
        const consistentGenerations = recentSuccessRates
            .filter(rate => rate >= MIN_SUCCESS_RATE).length;
        const recentGenerationTimes = this.generationBestTimes.slice(-SPEED_WINDOW);
        const recentTimes = recentGenerationTimes.filter(Number.isFinite);
        const averageTime = recentTimes.reduce((sum, time) => sum + time, 0) / recentTimes.length;
        const relativeTimeRange = recentTimes.length >= MIN_SPEED_SUCCESSFUL_GENERATIONS
            ? (Math.max(...recentTimes) - Math.min(...recentTimes)) / averageTime
            : Infinity;
        const consistentCompletion = recentSuccessRates.length === SUCCESS_WINDOW
            && consistentGenerations >= MIN_SUCCESSFUL_GENERATIONS;

        return {
            converged: this.generation >= MIN_GENERATIONS
                && consistentCompletion
                && recentGenerationTimes.length === SPEED_WINDOW
                && recentTimes.length >= MIN_SPEED_SUCCESSFUL_GENERATIONS
                && relativeTimeRange <= SPEED_TOLERANCE,
            consistentGenerations,
            recentSuccessRates,
            stableSolveGenerations: recentTimes.length,
            relativeTimeRange,
            thresholds: {
                minimumGenerations: MIN_GENERATIONS,
                successWindow: SUCCESS_WINDOW,
                minimumSuccessRate: MIN_SUCCESS_RATE,
                minimumSuccessfulGenerations: MIN_SUCCESSFUL_GENERATIONS,
                speedWindow: SPEED_WINDOW,
                minimumSpeedSuccessfulGenerations: MIN_SPEED_SUCCESSFUL_GENERATIONS,
                speedTolerance: SPEED_TOLERANCE
            }
        };
    }

    serializeModel(model) {
        return tf.tidy(() => model.getWeights().map((weight, index) => ({
            index,
            shape: [...weight.shape],
            values: Array.from(weight.dataSync())
        })));
    }

    dispose() {
        this.population.forEach(model => model.dispose());
        this.population = [];
    }

    mutate(bestModel, mutationRate = 0.01) {
        return tf.tidy(() => {
            const newModel = this.createModel(); // Cria um modelo zerado
            const weights = bestModel.getWeights(); // Pega os pesos do campeão

            const mutatedWeights = [];
            for (let i = 0; i < weights.length; i++) {
                const tensor = weights[i];

                // Cria uma matriz de "ruído" aleatório do mesmo tamanho do tensor original
                const noise = tf.randomNormal(tensor.shape, 0, 1).mul(mutationRate);

                // Soma os pesos originais com o ruído
                mutatedWeights.push(tensor.add(noise));
            }

            // Injeta os pesos mutados no novo modelo
            newModel.setWeights(mutatedWeights);
            return newModel;
        });
    }
}