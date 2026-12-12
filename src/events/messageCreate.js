const { handlePrefixCommand } = require("../handlers/commandHandler");
const { getAllValidPrefixes } = require("../utils/prefixStore");
const { JOCKIE_BOT_IDS } = require("../utils/jockieBotIds");
const { EmbedBuilder } = require("discord.js");
const coordinator = require("../utils/mongoCoordinator");

function isJockieNoBotsMessage(message) {
    if (!JOCKIE_BOT_IDS.has(message.author.id)) return false;
    const embedContent = (message.embeds || []).flatMap((embed) => [
        embed.title,
        embed.description,
        embed.author?.name,
        embed.footer?.text,
        ...(embed.fields || []).flatMap((field) => [field.name, field.value]),
    ]);
    const content = [message.content, ...embedContent]
        .filter(Boolean)
        .join(" ")
        .replace(/\s+/g, " ")
        .toLowerCase();
    return content.includes(
        "there are no more bots available in this server"
    );
}

async function respondToJockieNoBotsMessage(client, message) {
    const primaryClient = coordinator.getClient(
        coordinator.primaryBotId || "euphie_main"
    );
    if (client !== primaryClient || !isJockieNoBotsMessage(message)) return;

    const embed = new EmbedBuilder()
        .setColor(0xf4a7c7)
        .setTitle("No more JockieBots?")
        .setDescription(
            "You can use **Euphie Music** as an alternative!\n\n" +
                "Simply type `e!join` to start listening to your favorite music."
        );

    try {
        await message.channel.send({ embeds: [embed] });
    } catch (error) {
        console.error(
            `[euphire] Could not respond to Jockie’s no-bots message in channel ${message.channel.id}:`,
            error.message
        );
    }
}

async function sendBasicCommandsEmbed(client, message) {
    const supportUrl = "https://discord.gg/mCCyM8Msxm";
    const embed = new EmbedBuilder()
        .setColor(0xf4a7c7)
        .setDescription(
            "Basic commands\n" +
                `[\`e!play\`](${supportUrl}) - Play a track by link or search term\n` +
                `[\`e!skip\`](${supportUrl}) - Skip the current track\n` +
                `[\`e!leave\`](${supportUrl}) - Make the bot leave the voice channel\n` +
                `[\`e!setup\`](${supportUrl}) - Helps you setup certain bot features\n\n` +
                "Use the [`e!help`] command for more commands.\n\n" +
                "Support Server\n" +
                `Join our [Support Server](${supportUrl}) if you need help, want to get information about updates and issues or want to engage in community discussions with the developers!`
        );

    try {
        await message.channel.send({ embeds: [embed] });
    } catch (error) {
        console.error(
            `[euphire] Could not respond to a mention in channel ${message.channel.id}:`,
            error.message
        );
    }
}

/**
 * A leading @Euphie mention acts as a prefix: "@Euphie join" runs `join`.
 * A bare "@Euphie" sends the basic commands embed. Mentions that only come
 * from replying to a bot message (no literal <@id> in content) are ignored.
 */
async function respondToEuphieMention(client, message) {
    const botId = client.user?.id;
    if (!botId) return false;

    const content = message.content || "";
    const mentionMatch = content.match(new RegExp(`^\\s*<@!?${botId}>\\s*`));
    if (!mentionMatch) return false;

    const rest = content.slice(mentionMatch[0].length).trim();
    if (!rest) {
        await sendBasicCommandsEmbed(client, message);
        return true;
    }

    const prefixes = getAllValidPrefixes(message.guild.id, message.author.id);
    const prefix = prefixes[0] || "e!";
    let commandText = rest;
    const lower = commandText.toLowerCase();
    for (const p of prefixes) {
        if (p && lower.startsWith(p.toLowerCase())) {
            commandText = commandText.slice(p.length).trim();
            break;
        }
    }

    // Hide the bot from mentions so user-argument parsing sees real users only.
    const mentions = Object.create(message.mentions || null);
    if (message.mentions?.users) {
        mentions.users = message.mentions.users.filter((u) => u.id !== botId);
    }
    const commandMessage = Object.create(message);
    commandMessage.content = `${prefix} ${commandText}`;
    commandMessage.mentions = mentions;
    commandMessage.mentionBotId = botId;

    await handlePrefixCommand(client, commandMessage);
    return true;
}

module.exports = {
    name: "messageCreate",
    isJockieNoBotsMessage,
    async execute(client, message) {
        if (!message.guild) return;
        if (message.author.bot) {
            await respondToJockieNoBotsMessage(client, message);
            return;
        }

        if (await respondToEuphieMention(client, message)) return;

        // console.log(`[euphire] Message received: bot=${client.botId}, content="${message.content}", author=${message.author.id}`);

        if (await handlePrefixCommand(client, message)) return;
    },
};
