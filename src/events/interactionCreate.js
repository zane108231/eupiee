const { MessageFlags } = require("discord.js");
const { handleButtonInteraction } = require("../handlers/buttonHandler");
const coordinator = require("../utils/mongoCoordinator");
const { getGuildData } = require("../utils/mongoGuildData");
const {
    getServerSettings,
    getPreferredAvailableBotId,
    isCommandDisabled,
} = require("../utils/serverSettings");
const { isServerAdmin } = require("../utils/permissions");
const { embedifyPayload } = require("../utils/components");

/**
 * Route plain-text reply payloads through embed conversion so every
 * command response renders as an embed. Payloads that already contain
 * embeds, polls, or intentional pings pass through unchanged.
 */
function wrapReplyPayloads(interaction) {
    for (const name of ["reply", "editReply", "followUp", "update"]) {
        const original = interaction[name];
        if (typeof original !== "function") continue;
        interaction[name] = function (payload, ...rest) {
            return original.call(this, embedifyPayload(payload), ...rest);
        };
    }
}

/**
 * Music commands that require session routing
 */
const MUSIC_COMMANDS = new Set([
    "play", "skip", "pause", "resume", "stop", "leave", "dc", "join", "summon", "queue", "nowplaying",
    "radio", "search", "playleave", "playrecent", "playlistselect", "playingsingle", "albumsearch", "playlistsearch",
    "loop", "loopq", "repeat", "shuffle", "volume", "seek", "autoplay",
    "clear", "move", "remove", "insert", "lyrics",
    "forward", "backward", "end-time", "start-time", "skip-to",
    "previous", "vote-skip", "restart-queue", "select-random", "shuffle-repeat", "remove-after-played",
    "sort", "swap", "reverse", "reorder", "mass-move", "mass-remove",
    "remove-last", "remove-user", "remove-range", "remove-absent",
    "remove-current", "remove-keyword", "remove-duplicates", "song-info",
    "top-songs", "album-info", "artist-info", "searchlyrics", "save",
    "next-up", "upcoming", "requested", "recently-played", "queue-info",
    "session-statistics", "session-information", "resume-session",
    "transfer-ownership", "rebind", "claim-ownership", "guess-the-song",
    "leaderboard-games", "games"
]);

/**
 * Check if a command is a music command
 */
function isMusicCommand(commandName) {
    return MUSIC_COMMANDS.has(commandName.toLowerCase());
}

module.exports = {
    name: "interactionCreate",
    async execute(client, interaction) {
        wrapReplyPayloads(interaction);
        if (
            interaction.isModalSubmit() &&
            interaction.customId?.startsWith("clearglobalstats:modal:")
        ) {
            await require("../commands/clearglobalstats").handleModalSubmit(
                interaction
            );
            return;
        }

        if (
            interaction.isStringSelectMenu() &&
            interaction.customId?.startsWith("testbot:select:")
        ) {
            await require("../commands/testbot").handleSelection(interaction);
            return;
        }

        // Handle slash commands
        if (interaction.isChatInputCommand()) {
            const command = client.commands.get(interaction.commandName);
            if (!command) return;

            // Check if this bot should handle the command
            const botId = client.botId;
            const isMusic = isMusicCommand(interaction.commandName);
            const voiceChannelId = interaction.member?.voice?.channel?.id;
            const guildId = interaction.guildId || interaction.guild?.id;
            const guildData = guildId ? getGuildData(guildId) : null;
            const serverSettings = guildData
                ? getServerSettings(guildData)
                : null;
            const currentSessionOwner = voiceChannelId
                ? coordinator.resolveSessionOwner(
                      voiceChannelId,
                      interaction.guild
                  )
                : null;
            const ownedSessionElsewhere =
                isMusic &&
                !serverSettings?.multiBotOwnership &&
                interaction.commandName !== "join" &&
                voiceChannelId &&
                !currentSessionOwner
                    ? coordinator.getUserSessionInGuild(
                          interaction.user.id,
                          guildId,
                          voiceChannelId
                      )
                    : null;
            const ownedSessionForJoin =
                isMusic &&
                !serverSettings?.multiBotOwnership &&
                interaction.commandName === "join" &&
                voiceChannelId &&
                !currentSessionOwner
                    ? coordinator.getUserSessionInGuild(
                          interaction.user.id,
                          guildId,
                          voiceChannelId
                      )
                    : null;

            if (
                command.primaryOnly &&
                botId !== (coordinator.primaryBotId || "euphie_main")
            ) {
                return;
            }
            if (ownedSessionElsewhere) {
                const {
                    createOwnedSessionElsewherePayload,
                } = require("../utils/components");
                return interaction.reply({
                    ...createOwnedSessionElsewherePayload(
                        ownedSessionElsewhere.voiceChannelId
                    ),
                    flags: MessageFlags.Ephemeral,
                });
            }
            const preferredBotId =
                isMusic && voiceChannelId && serverSettings && !currentSessionOwner
                    ? getPreferredAvailableBotId(serverSettings, coordinator, guildId)
                    : null;
            const shouldHandle = ownedSessionForJoin
                ? botId === ownedSessionForJoin.botId
                : preferredBotId
                  ? botId === preferredBotId
                  : coordinator.shouldHandleCommand(
                        botId,
                        guildId,
                        voiceChannelId,
                        isMusic
                    );
            if (
                !command.primaryOnly &&
                !shouldHandle &&
                !ownedSessionForJoin
            ) {
                // This bot should not respond - let the correct bot handle it
                return;
            }

            if (serverSettings && isCommandDisabled(guildData, command.data.name)) {
                return interaction.reply({
                    content: `The \`${command.data.name}\` command is disabled in this server.`,
                    flags: MessageFlags.Ephemeral,
                });
            }
            if (
                isMusic &&
                voiceChannelId &&
                serverSettings?.sessionLocked &&
                command.data.name !== "claim-ownership" &&
                coordinator.getSessionDJ(voiceChannelId) !== interaction.user.id &&
                !isServerAdmin(interaction.member)
            ) {
                return interaction.reply({
                    content: "This music session is locked to the session owner and server administrators.",
                    flags: MessageFlags.Ephemeral,
                });
            }

            try {
                await command.execute(interaction, client);
            } catch (error) {
                console.error(`[euphire] Command error (${interaction.commandName}):`, error);
                
                // Handle expired interactions
                if (error.code === 10062) {
                    console.log("[euphire] Interaction expired - unable to respond");
                    return;
                }
                
                const reply = { content: "An error occurred.", flags: MessageFlags.Ephemeral };
                try {
                    if (interaction.replied || interaction.deferred) {
                        await interaction.followUp(reply);
                    } else {
                        await interaction.reply(reply);
                    }
                } catch (replyError) {
                    if (replyError.code === 10062) {
                        console.log("[euphire] Interaction expired during error reply");
                    } else {
                        console.error("[euphire] Error sending error reply:", replyError);
                    }
                }
            }
            return;
        }

        // Handle buttons and select menus
        if (interaction.isButton() || interaction.isStringSelectMenu()) {
            try {
                await handleButtonInteraction(client, interaction);
            } catch (error) {
                console.error("[euphire] Interaction error:", error);
                try {
                    if (!interaction.replied && !interaction.deferred) {
                        await interaction.deferUpdate();
                    }
                } catch (e) {
                    // ignore
                }
            }
        }
    },
};
