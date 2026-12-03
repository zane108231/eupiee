const {
    AttachmentBuilder,
    SlashCommandBuilder,
    MessageFlags,
    EmbedBuilder,
} = require("discord.js");
const { resumeGuildSession } = require("../utils/playbackRecovery");
const { getDB } = require("../utils/database");
const {
    addPlaybackSlashOptions,
    readPlaybackArguments,
} = require("../utils/playbackOptions");

function replyNoSavedSession(interaction) {
    return interaction.reply({
        embeds: [
            new EmbedBuilder()
                .setColor(0xed4245)
                .setDescription("You have no saved session"),
        ],
        flags: MessageFlags.Ephemeral,
    });
}

function formatSavedTrack(track) {
    const title = track?.displayTitle || track?.spotifyTitle || track?.title || "Unknown track";
    const author = track?.displayAuthor || track?.spotifyArtist || track?.author || "Unknown artist";
    return `${title} by ${author}`;
}

async function viewSavedSession(interaction) {
    const snapshots = await getDB()
        .collection("playbackSessions")
        .find({
            guildId: interaction.guild.id,
            sessionOwnerId: interaction.user.id,
        })
        .sort({ savedAt: -1 })
        .toArray();
    if (!snapshots.length) return replyNoSavedSession(interaction);

    const voiceChannelId =
        interaction.member?.voice?.channelId ||
        interaction.member?.voice?.channel?.id;
    const snapshot =
        snapshots.find((item) => item.voiceChannelId === voiceChannelId) ||
        snapshots[0];
    const queue = Array.isArray(snapshot.queue) ? snapshot.queue : [];
    const lines = [
        `Current: ${formatSavedTrack(snapshot.currentTrack)}`,
        `Position: ${Math.floor((Number(snapshot.positionMs) || 0) / 1000)} seconds`,
        `Upcoming tracks (${queue.length}):`,
        ...queue.map(
            (track, index) => `${index + 1}. ${formatSavedTrack(track)}`
        ),
    ];
    const description = lines.join("\n");
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle("Saved Session Queue")
        .setDescription(
            description.length <= 3900
                ? description
                : `The saved session has ${queue.length} upcoming tracks. The complete queue is attached.`
        );
    const payload = {
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
    };
    if (description.length > 3900) {
        payload.files = [
            new AttachmentBuilder(Buffer.from(description, "utf8"), {
                name: "saved-session-queue.txt",
            }),
        ];
    }
    return interaction.reply(payload);
}

module.exports = {
    aliases: ["resumesession"],
    data: addPlaybackSlashOptions(
        new SlashCommandBuilder()
            .setName("resume-session")
            .setDescription("Resume your saved music session"),
        ["view"]
    ),

    async execute(interaction) {
        const parsed = readPlaybackArguments(interaction, ["view"], null);
        if (parsed.error) {
            return interaction.reply({
                content: parsed.error,
                flags: MessageFlags.Ephemeral,
            });
        }
        if (!interaction.guild?.id) {
            return interaction.reply({
                content: "This command can only be used in a server.",
                flags: MessageFlags.Ephemeral,
            });
        }

        if (parsed.options.view) {
            return viewSavedSession(interaction);
        }

        try {
            const player = await resumeGuildSession(
                interaction.guild.id,
                interaction.user.id,
                interaction.member?.voice?.channelId ||
                    interaction.member?.voice?.channel?.id ||
                    null
            );
            if (!player) {
                return replyNoSavedSession(interaction);
            }

            const embed = new EmbedBuilder()
                .setColor(0x57f287)
                .setTitle("Session Resumed")
                .setDescription("Your saved music session has been resumed.");

            return interaction.reply({
                embeds: [embed],
                flags: MessageFlags.Ephemeral,
            });
        } catch (err) {
            if (
                err.message ===
                "There is no saved music session for your current voice channel."
            ) {
                return replyNoSavedSession(interaction);
            }
            return interaction.reply({
                content: err.message,
                flags: MessageFlags.Ephemeral,
            });
        }
    },
};
