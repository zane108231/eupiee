const {
    EmbedBuilder,
    SlashCommandBuilder,
} = require("discord.js");
const { getDB, isDBConnected } = require("../utils/database");

const activeGames = new Set();
const memoryGames = [];

function normalizeAnswer(value) {
    return String(value || "")
        .normalize("NFKD")
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .toLocaleLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

function getGuessOptions(args) {
    const options = { title: true, artist: false, matchPercentage: 100 };
    for (const arg of args) {
        const [name, value] = arg.replace(/^--/, "").split("=");
        if (name === "title" && value === "false") options.title = false;
        if (name === "artist") options.artist = value !== "false";
        if (name === "match-percentage" && value) {
            const percentage = Number(value.replace(/%$/, ""));
            if (Number.isFinite(percentage)) {
                options.matchPercentage = Math.min(100, Math.max(50, percentage));
            }
        }
    }
    return options;
}

function isCorrectGuess(guess, answers, matchPercentage) {
    const normalizedGuess = normalizeAnswer(guess);
    if (!normalizedGuess) return false;
    return answers.some((answer) => {
        const normalizedAnswer = normalizeAnswer(answer);
        if (!normalizedAnswer) return false;
        if (
            normalizedGuess === normalizedAnswer ||
            normalizedAnswer.includes(normalizedGuess) ||
            normalizedGuess.includes(normalizedAnswer)
        ) {
            return true;
        }
        const guessWords = new Set(normalizedGuess.split(" "));
        const answerWords = new Set(normalizedAnswer.split(" "));
        const commonWords = [...guessWords].filter((word) => answerWords.has(word));
        const percentage = (commonWords.length / answerWords.size) * 100;
        return percentage >= matchPercentage;
    });
}

async function saveGameResult(result) {
    memoryGames.push(result);
    if (!isDBConnected()) return;
    try {
        await getDB().collection("guessSongGames").insertOne(result);
    } catch (error) {
        console.error("[euphire] Could not save guess-the-song result:", error);
    }
}

async function readGames(query, limit = 10) {
    if (!isDBConnected()) {
        return memoryGames
            .filter((game) =>
                Object.entries(query).every(([key, value]) => game[key] === value)
            )
            .sort((left, right) => right.playedAt - left.playedAt)
            .slice(0, limit);
    }
    return getDB()
        .collection("guessSongGames")
        .find(query)
        .sort({ playedAt: -1 })
        .limit(limit)
        .toArray();
}

async function showGames(interaction) {
    const id = interaction.options?.getString?.("id") ||
        (interaction.args || []).join(" ").trim();
    const query = { guildId: interaction.guild.id, userId: interaction.user.id };
    const games = await readGames(query, 10);
    const selected = id
        ? games.filter((game) => String(game._id || game.gameId) === id)
        : games;
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle("Your guess the song games")
        .setDescription(
            selected.length
                ? selected
                      .map(
                          (game, index) =>
                              `**${index + 1}.** ${game.correct ? "Won" : "Played"} · ${game.trackTitle} · <@${game.userId}>`
                      )
                      .join("\n")
                      .slice(0, 4000)
                : "You have not played any guess the song games yet."
        );
    return interaction.reply({ embeds: [embed] });
}

async function showLeaderboard(interaction) {
    const games = await readGames({ guildId: interaction.guild.id }, 500);
    const wins = new Map();
    for (const game of games) {
        if (game.correct) {
            wins.set(game.userId, (wins.get(game.userId) || 0) + 1);
        }
    }
    const rows = [...wins.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, 10);
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle("Guess the song leaderboard")
        .setDescription(
            rows.length
                ? rows.map(([userId, count], index) => `**${index + 1}.** <@${userId}> — ${count} wins`).join("\n")
                : "No games have been won in this server yet."
        );
    return interaction.reply({ embeds: [embed] });
}

async function startGuessGame(interaction, client) {
    const player = client.riffy?.players?.get(interaction.guild.id);
    const track = player?.current;
    const voiceChannelId = interaction.member?.voice?.channel?.id;
    if (
        !voiceChannelId ||
        player?.voiceChannel !== voiceChannelId ||
        !track?.info?.title
    ) {
        return interaction.reply({
            content: "Start playing a track first, then run `e!guess the song`.",
        });
    }
    const activeKey = `${interaction.guild.id}:${interaction.channel.id}`;
    if (activeGames.has(activeKey)) {
        return interaction.reply({
            content: "A guess the song game is already active in this channel.",
        });
    }
    activeGames.add(activeKey);
    const args = interaction.args || [];
    const options = getGuessOptions(args);
    const answers = [];
    if (options.title) answers.push(track.info.title);
    if (options.artist && track.info.author) answers.push(track.info.author);
    if (!answers.length) answers.push(track.info.title);

    await interaction.reply({
        embeds: [
            new EmbedBuilder()
                .setColor(0x2b2d31)
                .setTitle("Guess the song")
                .setDescription(
                    "Listen to the current track and be the first to guess it. You have 60 seconds."
                )
                .setFooter({ text: `Round length: 60 seconds · Match: ${options.matchPercentage}%` }),
        ],
    });
    const collector = interaction.channel.createMessageCollector({
        time: 60000,
        filter: (message) => !message.author.bot,
    });
    let winner = null;
    collector.on("collect", (message) => {
        if (!isCorrectGuess(message.content, answers, options.matchPercentage)) return;
        winner = message.author;
        collector.stop("correct");
    });
    collector.on("end", async (_collected, reason) => {
        try {
            const trackName = `**${track.info.title}** by **${track.info.author || "Unknown"}**`;
            if (reason === "correct" && winner) {
                const embed = new EmbedBuilder()
                    .setColor(0x57f287)
                    .setTitle("Correct guess")
                    .setDescription(`The song was ${trackName}.`);
                await interaction.channel.send({
                    content: `<@${winner.id}>`,
                    embeds: [embed],
                    allowedMentions: { users: [winner.id] },
                });
            } else {
                const embed = new EmbedBuilder()
                    .setColor(0x2b2d31)
                    .setTitle("Time's up")
                    .setDescription(`The song was ${trackName}.`);
                await interaction.channel.send({ embeds: [embed] });
            }
            await saveGameResult({
                guildId: interaction.guild.id,
                channelId: interaction.channel.id,
                userId: winner?.id || interaction.user.id,
                trackTitle: track.info.title,
                trackAuthor: track.info.author || "",
                correct: Boolean(winner),
                playedAt: Date.now(),
            });
        } catch (error) {
            console.error("[euphire] Guess-the-song game ended with an error:", error);
        } finally {
            activeGames.delete(activeKey);
        }
    });
}

module.exports = {
    commands: [
        {
            aliases: [],
            data: new SlashCommandBuilder()
                .setName("games")
                .setDescription("See your guess the song games")
                .addStringOption((option) =>
                    option
                        .setName("id")
                        .setDescription("Game ID")
                        .setRequired(false)
                ),
            async execute(interaction) {
                return showGames(interaction);
            },
        },
        {
            aliases: ["guess the song", "gts"],
            data: new SlashCommandBuilder()
                .setName("guess-the-song")
                .setDescription("Play a guess the song game"),
            async execute(interaction, client) {
                return startGuessGame(interaction, client);
            },
        },
        {
            aliases: ["leaderboard games", "lb games"],
            data: new SlashCommandBuilder()
                .setName("leaderboard-games")
                .setDescription("Show the guess the song leaderboard"),
            async execute(interaction) {
                return showLeaderboard(interaction);
            },
        },
    ],
};
