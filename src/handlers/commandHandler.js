const fs = require("fs");
const path = require("path");
const { Collection, EmbedBuilder } = require("discord.js");
const {
    createErrorEmbed,
    createOwnedSessionElsewherePayload,
} = require("../utils/components");
const { PREFIX, createPrefixInteraction } = require("../utils/prefix");
const { getPrefix, getAllValidPrefixes } = require("../utils/prefixStore");
const coordinator = require("../utils/mongoCoordinator");
const { getGuildData } = require("../utils/mongoGuildData");
const {
    getServerSettings,
    getPreferredAvailableBotId,
    isCommandDisabled,
} = require("../utils/serverSettings");
const { isServerAdmin } = require("../utils/permissions");
const advancedCommands = require("../commands/advanced");
const collectionCommand = require("../commands/collection");

const prefixFallbackNames = [
    ...advancedCommands.commands.map((command) => command.data.name),
    ...advancedCommands.multiWordAliases.map(([phrase]) => phrase),
    collectionCommand.data.name,
    ...collectionCommand.aliases,
    "resumesession",
    "resume session",
    "album search",
    "playlist search",
    "autoplay toggle",
    "wind to",
    "repeat queue",
    "repeat current",
    "repeat disable",
    "update",
];
const prefixFallbackPattern = new RegExp(
    `^e!\\s*(?:${prefixFallbackNames
        .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\-/g, "-").replace(/ /g, "\\s+"))
        .sort((a, b) => b.length - a.length)
        .join("|")})(?:\\s|$)`,
    "i"
);

/**
 * Music commands that require session routing
 */
const MUSIC_COMMANDS = new Set([
    "play", "p",
    "radio", "search", "playleave", "playrecent", "playlistselect",
    "playingsingle", "albumsearch", "playlistsearch",
    "skip", "s", "next",
    "pause",
    "resume",
    "stop", "leave", "dc",
    "join", "summon",
    "queue", "q", "list",
    "nowplaying", "np",
    "loop", "loopq", "repeat",
    "shuffle",
    "volume", "vol",
    "seek",
    "autoplay",
    "clear",
    "move",
    "remove",
    "insert",
    "lyrics", "lyric", "ly",
    "permission", "permissions", "perms",
    "forward", "backward", "end-time",
    "start-time", "skip-to", "previous", "vote-skip", "restart-queue",
    "select-random", "shuffle-repeat", "remove-after-played", "sort", "swap", "reverse",
    "reorder", "mass-move", "mass-remove", "remove-last", "remove-user",
    "remove-range", "remove-absent", "remove-current", "remove-keyword",
    "remove-duplicates", "song-info", "top-songs", "album-info",
    "artist-info", "searchlyrics", "save", "next-up", "upcoming",
    "requested", "recently-played", "queue-info", "session-statistics",
    "session-information", "resume-session", "transfer-ownership",
    "8d", "bassboost",
    "rebind", "claim-ownership", "guess-the-song", "leaderboard-games",
    "games"
]);

/**
 * Check if a command is a music command
 */
function isMusicCommand(commandName) {
    return MUSIC_COMMANDS.has(commandName.toLowerCase());
}

/**
 * Load all commands from the commands directory
 */
function loadCommands(client) {
    client.commands = new Collection();
    client.aliases = new Collection();

    const commandsPath = path.join(__dirname, "..", "commands");

    if (!fs.existsSync(commandsPath)) {
        console.warn("[euphire] No commands directory found.");
        return;
    }

    const commandFiles = fs
        .readdirSync(commandsPath)
        .filter((file) => file.endsWith(".js"));

    for (const file of commandFiles) {
        try {
            const command = require(path.join(commandsPath, file));
            const definitions = Array.isArray(command.commands)
                ? command.commands
                : [command];
            for (const definition of definitions) {
                if (!definition.data || !definition.execute || definition.hidden) {
                    continue;
                }
                client.commands.set(definition.data.name, definition);
                const aliases = definition.aliases || [];
                for (const alias of aliases) {
                    client.aliases.set(alias.toLowerCase(), definition);
                }
                const aliasNote = aliases.length
                    ? ` (${aliases.map((a) => PREFIX + a).join(", ")})`
                    : "";
                console.log(
                    `[euphire] Loaded command: ${PREFIX}${definition.data.name}${aliasNote}`
                );
            }
            if (!definitions.some((definition) => definition.data && definition.execute)) {
                console.warn(`[euphire] Command ${file} is missing "data" or "execute".`);
            }
        } catch (err) {
            console.error(`[euphire] Failed to load command ${file}:`, err.message);
        }
    }
}

function resolveCommand(client, name) {
    const key = name.toLowerCase();
    if (key === "update") return require("../commands/update");
    return client.commands.get(key) || client.aliases.get(key) || null;
}

/**
 * Run a prefix command from a guild message. Returns true if the message
 * started with the prefix so it is handled as a command.
 */
async function handlePrefixCommand(client, message) {
    if (!message.guild || message.author.bot) return false;
    const prefixes = getAllValidPrefixes(message.guild.id, message.author.id);
    let matchedPrefix = null;
    for (const p of prefixes) {
        if (
            p &&
            message.content.slice(0, p.length).toLowerCase() ===
                p.toLowerCase()
        ) {
            matchedPrefix = p;
            break;
        }
    }
    if (
        !matchedPrefix &&
        prefixFallbackPattern.test(message.content)
    ) {
        matchedPrefix = "e!";
    }
    if (!matchedPrefix) return false;

    const without = message.content.slice(matchedPrefix.length).trim();
    if (!without) return true;

    let command = null;
    let args = [];
    let matchedAlias = null;

    // Check multi-word permission aliases
    const advancedPatterns = advancedCommands.multiWordAliases.map(
        ([phrase, commandName]) => ({
            alias: phrase,
            pattern: new RegExp(
                `^${phrase.split(" ").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")}\\b`,
                "i"
            ),
            cmd: commandName,
            prefixArgs: [],
        })
    );
    const multiWordPatterns = [
        ...advancedPatterns,
        { pattern: /^wind\s+to\b/i, cmd: "seek", prefixArgs: [] },
        { pattern: /^resume\s+session\b/i, cmd: "resume-session", prefixArgs: [] },
        { pattern: /^album\s+search\b/i, cmd: "albumsearch", prefixArgs: [] },
        { pattern: /^playlist\s+search\b/i, cmd: "playlistsearch", prefixArgs: [] },
        { pattern: /^autoplay\s+toggle\b/i, cmd: "autoplay", prefixArgs: [] },
        // 3-word patterns
        { pattern: /^(?:allow\s+all\s+permissions|permission\s+allow\s+all|permissions\s+allow\s+all|permissions\s+add\s+all|permission\s+add\s+all|add\s+all\s+permissions)\b/i, cmd: "permission", prefixArgs: ["allow", "all"] },
        { pattern: /^(?:permissions\s+remove\s+all|remove\s+all\s+permissions|permission\s+remove\s+all|deny\s+all\s+permissions|permission\s+deny\s+all|permissions\s+deny\s+all)\b/i, cmd: "permission", prefixArgs: ["deny", "all"] },
        // 2-word patterns
        { pattern: /^(?:permissions\s+allow|allow\s+permission|permissions\s+add|permission\s+add|add\s+permission)\b/i, cmd: "permission", prefixArgs: ["allow"] },
        { pattern: /^(?:permissions\s+remove|permission\s+remove|remove\s+permission|permissions\s+deny|permission\s+deny|deny\s+permission)\b/i, cmd: "permission", prefixArgs: ["deny"] },
        { pattern: /^(?:reset\s+permissions|permissions\s+reset|permission\s+reset)\b/i, cmd: "permission", prefixArgs: ["reset"] },
        ...Array.from(client.aliases.entries())
            .filter(([alias]) => /\s/.test(alias))
            .sort(([left], [right]) => right.length - left.length)
            .map(([alias, definition]) => ({
                pattern: new RegExp(
                    `^${alias
                        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
                        .replace(/\s+/g, "\\s+")}(?:\\s|$)`,
                    "i"
                ),
                cmd: definition.data.name,
                prefixArgs: [],
                alias,
            })),
    ];

    for (const item of multiWordPatterns) {
        const match = without.match(item.pattern);
        if (match) {
            command = resolveCommand(client, item.cmd);
            matchedAlias = item.alias || null;
            const remainder = without.slice(match[0].length).trim();
            args = [...item.prefixArgs, ...(remainder ? remainder.split(/\s+/) : [])];
            break;
        }
    }

    if (!command) {
        const [rawName, ...restArgs] = without.split(/\s+/);
        command = resolveCommand(client, rawName);
        args = restArgs;
        if (client.aliases.has(rawName.toLowerCase())) {
            matchedAlias = rawName.toLowerCase();
        }
    }

    // Check if this bot should handle the command BEFORE checking if command exists
    const botId = client.botId;
    const isMusic = command ? isMusicCommand(command.data.name) : false;
    const voiceChannelId = message.member.voice?.channel?.id;
    const guildId = message.guild?.id;
    const guildData = getGuildData(guildId);
    const serverSettings = getServerSettings(guildData);

    if (
        command?.primaryOnly &&
        botId !== (coordinator.primaryBotId || "euphie_main")
    ) {
        return true;
    }
    if (command?.slashOnly) return true;

    const currentSessionOwner = voiceChannelId
        ? coordinator.resolveSessionOwner(voiceChannelId, message.guild)
        : null;
    const ownedSessionElsewhere =
        !serverSettings.multiBotOwnership &&
        command &&
        isMusicCommand(command.data.name) &&
        command.data.name !== "join" &&
        voiceChannelId &&
        !currentSessionOwner
            ? coordinator.getUserSessionInGuild(
                  message.author.id,
                  guildId,
                  voiceChannelId
              )
            : null;
    const ownedSessionForJoin =
        !serverSettings.multiBotOwnership &&
        command?.data.name === "join" &&
        isMusic &&
        voiceChannelId &&
        !currentSessionOwner
            ? coordinator.getUserSessionInGuild(
                  message.author.id,
                  guildId,
                  voiceChannelId
              )
            : null;

    if (ownedSessionElsewhere) {
        if (botId === coordinator.getFirstBotInGuild(guildId)) {
            const interaction = createPrefixInteraction(
                message,
                command,
                args
            );
            await interaction.reply(
                createOwnedSessionElsewherePayload(
                    ownedSessionElsewhere.voiceChannelId
                )
            );
        }
        return true;
    }

    let shouldHandle;
    if (ownedSessionForJoin) {
        shouldHandle = botId === ownedSessionForJoin.botId;
    } else if (command?.primaryOnly) {
        shouldHandle = true;
    } else {
        const preferredBotId =
            isMusic && !currentSessionOwner
                ? getPreferredAvailableBotId(serverSettings, coordinator, guildId)
                : null;
        shouldHandle = preferredBotId
            ? botId === preferredBotId
            : coordinator.shouldHandleCommand(
                  botId,
                  guildId,
                  voiceChannelId,
                  isMusic,
                  message.author.id
              );
    }
    // console.log(`[euphire] Command routing: bot=${botId}, guild=${guildId}, command=${command?.data?.name || rawName}, voiceChannel=${voiceChannelId}, shouldHandle=${shouldHandle}, isMusic=${isMusic}`);

    if (!shouldHandle) {
        // A command sent by directly mentioning a specific bot ("@Euphie join")
        // should tell the user which bot to mention when this one is busy in
        // another voice channel of the same server.
        const mentionBotId = message.mentionBotId || null;
        if (
            mentionBotId &&
            mentionBotId === client.user?.id &&
            isMusic &&
            guildId &&
            voiceChannelId
        ) {
            const occupiedVoiceChannelId =
                coordinator.getBotVoiceChannelInGuild(botId, guildId);
            const userOwnsSession = coordinator.getUserSessionInGuild(
                message.author.id,
                guildId,
                voiceChannelId
            );
            if (
                occupiedVoiceChannelId &&
                occupiedVoiceChannelId !== voiceChannelId &&
                !userOwnsSession
            ) {
                const channelName =
                    message.guild?.channels?.cache?.get(
                        occupiedVoiceChannelId
                    )?.name || "another channel";

                const sessionOwner =
                    coordinator.getSessionOwner(voiceChannelId) ||
                    coordinator.resolveSessionOwner(
                        voiceChannelId,
                        message.guild
                    );
                const ownerClient = sessionOwner
                    ? coordinator.getClient(sessionOwner)
                    : null;
                const availableBotId = coordinator.getAvailableBotInGuild(
                    guildId
                );
                const availableClient = availableBotId
                    ? coordinator.getClient(availableBotId)
                    : null;
                const suggestedClient = ownerClient?.user
                    ? ownerClient
                    : availableClient?.user
                      ? availableClient
                      : null;

                if (suggestedClient) {
                    const embed = new EmbedBuilder()
                        .setColor(0xed4245)
                        .setDescription(
                            `I am already in **${channelName}** and you do not own the session, please use <@${suggestedClient.user.id}> instead!`
                        );
                    try {
                        await message.channel.send({ embeds: [embed] });
                    } catch (error) {
                        console.error(
                            `[euphire] Could not send busy-bot notice in guild ${guildId}:`,
                            error.message
                        );
                    }
                } else {
                    const { buildNoBotsAvailablePayload } = require("../utils/playback");
                    try {
                        await message.channel.send(buildNoBotsAvailablePayload());
                    } catch (error) {
                        console.error(
                            `[euphire] Could not send no-bots notice in guild ${guildId}:`,
                            error.message
                        );
                    }
                }
            }
        }
        // This bot should not respond - let the correct bot handle it
        return true;
    }

    if (!command) {
        // Silently ignore unknown commands
        return true;
    }

    if (isCommandDisabled(guildData, command.data.name)) {
        const interaction = createPrefixInteraction(message, command, args);
        interaction.matchedAlias = matchedAlias;
        await interaction.reply({
            content: `The \`${command.data.name}\` command is disabled in this server.`,
        });
        return true;
    }

    if (
        isMusic &&
        voiceChannelId &&
        serverSettings.sessionLocked &&
        command.data.name !== "claim-ownership" &&
        coordinator.getSessionDJ(voiceChannelId) !== message.author.id &&
        !isServerAdmin(message.member)
    ) {
        const interaction = createPrefixInteraction(message, command, args);
        await interaction.reply({
            content: "This music session is locked to the session owner and server administrators.",
        });
        return true;
    }

    const testBotId = isMusic
        ? coordinator.getDeveloperTestBot(message.author.id, guildId)
        : null;
    if (
        testBotId === botId &&
        voiceChannelId &&
        !coordinator.getSessionOwner(voiceChannelId) &&
        !ownedSessionForJoin &&
        !coordinator.isBotAvailable(botId, guildId)
    ) {
        const botLabel =
            coordinator.botConfigs.find((bot) => bot.id === botId)?.name ||
            botId;
        const interaction = createPrefixInteraction(message, command, args);
        await interaction.reply({
            embeds: [
                createErrorEmbed(
                    `${botLabel} is already in use in another voice channel in this server. End that session or choose another test bot with \`/testbot\`.`
                ),
            ],
        });
        return true;
    }

    // console.log(`[euphire] Bot ${botId} will handle command ${command.data.name}`);

    const interaction = createPrefixInteraction(message, command, args);
    interaction.matchedAlias = matchedAlias;
    if (!client._pendingCommandExecutions) {
        client._pendingCommandExecutions = new Set();
    }
    const execution = (async () => {
        try {
            await command.execute(interaction, client);
        } catch (error) {
            console.error(`[euphire] Prefix command error (${command.data.name}):`, error);
            try {
                if (interaction.replied || interaction.deferred) {
                    await interaction.followUp({
                        embeds: [createErrorEmbed("An error occurred.")],
                    });
                } else {
                    await interaction.reply({
                        embeds: [createErrorEmbed("An error occurred.")],
                    });
                }
            } catch {
                // ignore
            }
        } finally {
            if (serverSettings.autoDeleteCommands) {
                try {
                    await message.delete();
                } catch (error) {
                    console.warn(
                        `[euphire] Could not delete command message ${message.id}:`,
                        error.message
                    );
                }
            }
        }
    })();
    client._pendingCommandExecutions.add(execution);
    try {
        await execution;
    } finally {
        client._pendingCommandExecutions.delete(execution);
    }

    return true;
}

module.exports = { loadCommands, handlePrefixCommand };
