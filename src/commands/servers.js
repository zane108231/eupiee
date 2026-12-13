const {
    SlashCommandBuilder,
    MessageFlags,
    EmbedBuilder,
    PermissionFlagsBits,
} = require("discord.js");
const coordinator = require("../utils/mongoCoordinator");
const { isDeveloper } = require("../utils/developerAccess");

async function getGuildInviteUrl(guild) {
    try {
        const me =
            guild.members.me ||
            (await guild.members.fetchMe().catch(() => null));
        if (!me) return null;
        const canInvite = (channel) =>
            channel &&
            typeof channel.isTextBased === "function" &&
            channel.isTextBased() &&
            channel.permissionsFor(me)?.has(
                PermissionFlagsBits.CreateInstantInvite
            );
        const channel = canInvite(guild.systemChannel)
            ? guild.systemChannel
            : guild.channels.cache.find((c) => canInvite(c));
        if (!channel) return null;

        try {
            const invites = await channel.invites.fetch();
            const usable = invites.find(
                (inv) =>
                    (!inv.maxAge || inv.expiresAt > Date.now()) &&
                    (inv.maxUses === 0 || inv.uses < inv.maxUses)
            );
            if (usable) return usable.url;
        } catch {
            // Fall through to creating a new invite.
        }

        const invite = await channel.createInvite({
            maxAge: 86400,
            maxUses: 0,
            unique: false,
            reason: "Euphie /servers command",
        });
        return invite.url;
    } catch {
        return null;
    }
}

module.exports = {
    primaryOnly: true,
    slashOnly: true,
    data: new SlashCommandBuilder()
        .setName("servers")
        .setDescription("List every server the Euphie bots are currently in, with invite links (developer only)"),

    async execute(interaction) {
        if (!isDeveloper(interaction.user?.id)) {
            return interaction.reply({
                content: "Only a configured Euphie developer can use this command.",
                flags: MessageFlags.Ephemeral,
            });
        }

        const clients = coordinator.getAllClients();
        if (!clients.length) {
            return interaction.reply({
                content: "No Euphie bot clients are online.",
                flags: MessageFlags.Ephemeral,
            });
        }

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const sections = [];
        let totalGuilds = 0;
        for (const client of clients) {
            if (!client?.user) continue;
            const guilds = [...client.guilds.cache.values()].sort((a, b) =>
                a.name.localeCompare(b.name)
            );
            totalGuilds += guilds.length;
            const botName = client.user.username || client.botId || "unknown";

            const lines = await Promise.all(
                guilds.map(async (g) => {
                    const inviteUrl = await getGuildInviteUrl(g);
                    const link = inviteUrl ? ` — [invite](${inviteUrl})` : "";
                    return `• **${g.name}** — \`${g.id}\` (${g.memberCount ?? "?"} members)${link}`;
                })
            );

            sections.push(
                `**${botName}** (${client.botId || "?"}) — ${guilds.length} server(s)\n${
                    lines.length ? lines.join("\n") : "• *(no servers)*"
                }`
            );
        }

        const embed = new EmbedBuilder()
            .setColor(0x2b2d31)
            .setTitle(`Euphie Bot Servers — ${totalGuilds} total`)
            .setDescription(sections.join("\n\n").slice(0, 4000));

        return interaction.editReply({
            embeds: [embed],
        });
    },
};
