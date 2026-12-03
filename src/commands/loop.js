const { SlashCommandBuilder, EmbedBuilder } = require("discord.js");
const { getGuildData, saveGuildData } = require("../utils/mongoGuildData");
const { requireMusicAction } = require("../utils/permissions");
const { persistPlayer } = require("../utils/playbackRecovery");

module.exports = {
    aliases: [
        "repeat",
        "loopq",
        "loopqueue",
        "repeat current",
        "repeatcurrent",
        "loop current",
        "loopcurrent",
        "repeat c",
        "repeatc",
        "loop c",
        "loopc",
        "repeat disable",
        "repeatdisable",
        "loop disable",
        "loopdisable",
        "repeat off",
        "repeatoff",
        "loop off",
        "loopoff",
        "repeat queue",
        "repeatqueue",
        "loop queue",
        "loop all",
        "repeat q",
        "loopall",
        "repeatq",
        "loop q",
        "lq",
        "rq",
        "la",
    ],
    data: new SlashCommandBuilder()
        .setName("loop")
        .setDescription("Toggle track or queue loop mode")
        .addStringOption((opt) =>
            opt
                .setName("mode")
                .setDescription("Loop mode (track, queue, or off)")
                .setRequired(false)
                .addChoices(
                    { name: "Track", value: "track" },
                    { name: "Queue", value: "queue" },
                    { name: "Off", value: "none" }
                )
        ),

    async execute(interaction, client) {
        const player = await requireMusicAction(interaction, client, "loop");
        if (!player) return;

        const guildId = interaction.guild.id;
        const guildData = getGuildData(guildId);
        const currentLoop = player.loop || guildData.loop || "none";

        const rawArgs = interaction.args || [];
        const rawFirst = (rawArgs[0] || "").toLowerCase().trim();
        const modeOpt = (interaction.options?.getString("mode") || "").toLowerCase().trim();
        const rawCommand = interaction.message?.content
            ?.trim()
            .split(/\s+/)[0]
            ?.toLowerCase();
        const matchedAlias = String(interaction.matchedAlias || "").toLowerCase();

        // Check if queue loop was requested (e!loopq, e!loopqueue, e!loop q, e!loop queue, /loop mode:queue)
        const isQueueTarget =
            ["repeat queue", "repeatqueue", "loop queue", "loopqueue", "loop all", "repeat q", "loopall", "repeatq", "loop q", "loopq", "lq", "rq", "la"].includes(matchedAlias) ||
            interaction.commandName === "loopq" ||
            rawCommand?.endsWith("loopq") ||
            rawCommand?.endsWith("loopqueue") ||
            rawFirst === "q" ||
            rawFirst === "queue" ||
            modeOpt === "queue";

        // Check if explicit off / none was requested
        const isExplicitOff =
            ["repeat disable", "repeatdisable", "loop disable", "loopdisable", "repeat off", "repeatoff", "loop off", "loopoff"].includes(matchedAlias) ||
            rawFirst === "off" ||
            rawFirst === "none" ||
            rawFirst === "disable" ||
            modeOpt === "none";

        let newMode = "none";
        let messageText = "";

        if (isExplicitOff) {
            newMode = "none";
            if (currentLoop === "queue") {
                messageText = "I will no longer repeat the queue";
            } else {
                messageText = "I will no longer repeat the current track";
            }
        } else if (isQueueTarget) {
            if (currentLoop === "queue") {
                newMode = "none";
                messageText = "I will no longer repeat the queue";
            } else {
                newMode = "queue";
                messageText = "I will now repeat the queue :repeat:";
            }
        } else {
            // Track loop toggle (e!loop, e!loop track, /loop mode:track, or e!repeat)
            if (currentLoop === "track") {
                newMode = "none";
                messageText = "I will no longer repeat the current track";
            } else {
                newMode = "track";
                messageText = "I will now repeat the current track :repeat_one:";
            }
        }

        // Apply new loop state
        player.setLoop(newMode);
        if (newMode === "queue") {
            player._queueLoopRepeatTracks = [];
        } else {
            delete player._queueLoopRepeatTracks;
        }
        guildData.loop = newMode;
        await saveGuildData(guildId, guildData);
        await persistPlayer(client, player);

        // Green line on left side of rectangle embed message (0x00FF00)
        const embed = new EmbedBuilder()
            .setColor(0x00ff00)
            .setDescription(messageText);

        return interaction.reply({ embeds: [embed] });
    },
};
