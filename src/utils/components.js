const {
    ContainerBuilder,
    TextDisplayBuilder,
    EmbedBuilder,
    SeparatorBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    SectionBuilder,
    ThumbnailBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
} = require("discord.js");
const { ButtonStyle } = require("discord.js");
const {
    getSpotifyTrackDisplayParts,
    getSpotifyTrackFailureName,
    getSpotifyTrackUrl,
} = require("./search");

/**
 * Format milliseconds to mm:ss
 */
function formatDuration(ms) {
    if (!ms || isNaN(ms)) return "0:00";
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const FALLBACK_ART = "https://i.imgur.com/4YFmJMi.png";

function safeArtworkUrl(track) {
    const raw = track?.info?.artworkUrl || track?.info?.thumbnail || FALLBACK_ART;
    if (typeof raw !== "string") return FALLBACK_ART;
    const url = raw.trim();
    if (!/^https?:\/\//i.test(url)) return FALLBACK_ART;
    return url;
}

const SPOTIFY_EMOJI_NAME = "spotifyy";
const SPOTIFY_EMOJIS = {
    euphie_main: "1577304720496791685",
    euphie_1: "1577326588801061076",
    euphie_2: "1577326655926444103",
    euphie_3: "1577326703686983812",
    euphie_4: "1577326783064449095",
};

const BOT_USER_IDS = {
    "1561215064613068810": "1577304720496791685", // Euphie
    "1561221189970567380": "1577326588801061076", // Euphie (1)
    "1561215584358895758": "1577326655926444103", // Euphie (2)
};

function formatSpotifyEmoji(id) {
    return `<:${SPOTIFY_EMOJI_NAME}:${id}>`;
}

function getSpotifyEmoji(client = null, player = null) {
    // 1. Try application emoji cache
    if (client?.application?.emojis?.cache) {
        const appEmoji = client.application.emojis.cache.find(
            (emoji) => emoji.name === SPOTIFY_EMOJI_NAME
        );
        if (appEmoji) return formatSpotifyEmoji(appEmoji.id);
    }

    // 2. Try guild emojis
    if (client?.emojis?.cache) {
        const guildEmoji = client.emojis.cache.find(
            (emoji) => emoji.name === SPOTIFY_EMOJI_NAME
        );
        if (guildEmoji) return formatSpotifyEmoji(guildEmoji.id);
    }

    // 3. Fallback by client.botId
    if (client?.botId && SPOTIFY_EMOJIS[client.botId]) {
        return formatSpotifyEmoji(SPOTIFY_EMOJIS[client.botId]);
    }

    // 4. Fallback by client.user.id
    if (client?.user?.id && BOT_USER_IDS[client.user.id]) {
        return formatSpotifyEmoji(BOT_USER_IDS[client.user.id]);
    }

    // 5. Try player session owner from coordinator
    if (player?.voiceChannel) {
        try {
            const coordinator = require("./mongoCoordinator");
            const sessionOwner = coordinator.getSessionOwner(player.voiceChannel);
            if (sessionOwner && SPOTIFY_EMOJIS[sessionOwner]) {
                return formatSpotifyEmoji(SPOTIFY_EMOJIS[sessionOwner]);
            }
        } catch (_) {}
    }

    // Default to Euphie Main
    return formatSpotifyEmoji(SPOTIFY_EMOJIS.euphie_main);
}

/**
 * Create the "Now Playing" container using Components V2
 * Format for .fmbot scrobbling: "<:spotifyy:emoji> Started playing [Song Title by Artist](Spotify URL)"
 * No image, just the embed message
 */
function createNowPlayingContainer(track, player, guildData, musicardBuffer, client = null) {
    const container = new ContainerBuilder();
    const { title, artist } = getSpotifyTrackDisplayParts(track);

    const activeClient = client || player?.node?.riffy?.client || player?.client || null;
    const spotifyEmoji = getSpotifyEmoji(activeClient, player);
    const spotifyUrl = getSpotifyTrackUrl(track);
    const escapedTitle = title.replace(/[\[\]]/g, "\\$&").slice(0, 512);
    const escapedArtist = artist
        ? artist.replace(/[\[\]]/g, "\\$&").slice(0, 256)
        : null;
    const displayText = escapedArtist
        ? `**${escapedTitle}** **by** **${escapedArtist}**`
        : `**${escapedTitle}**`;

    let messageContent = `${spotifyEmoji} Started playing ${displayText}`;
    if (spotifyUrl) {
        messageContent = `${spotifyEmoji} Started playing [${displayText}](${spotifyUrl})`;
    }

    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(messageContent)
    );

    return container;
}

function getCouldNotPlayDescription(track) {
    const trackName = getSpotifyTrackFailureName(track);
    if (!trackName) return "Could not find any audio source";

    const spotifyUrl = getSpotifyTrackUrl(track);
    const linkedTrackName = spotifyUrl
        ? `**[${trackName}](${spotifyUrl})**`
        : `**${trackName}**`;
    return `Could not find any audio source for ${linkedTrackName}`;
}

function createCouldNotPlayEmbed(track) {
    return new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(getCouldNotPlayDescription(track));
}

function createErrorEmbed(description) {
    return new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(description);
}

function createOwnedSessionElsewherePayload() {
    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(
            "You already own a session in Euphie, use the join command if you want it here instead!"
        );
    const button = new ButtonBuilder()
        .setCustomId("session_join_info")
        .setLabel("Info")
        .setStyle(ButtonStyle.Secondary);

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(button)],
    };
}

/**
 * Create queue display container with pagination
 */
function createQueueContainer(queue, currentTrack, page = 0) {
    const container = new ContainerBuilder();
    const pageSize = 10;
    const totalTracks = queue ? queue.length : 0;
    const totalPages = Math.max(1, Math.ceil(totalTracks / pageSize));

    // Clamp page
    if (page < 0) page = 0;
    if (page >= totalPages) page = totalPages - 1;

    // --- Total duration ---
    let totalDuration = 0;
    if (currentTrack && currentTrack.info.length) totalDuration += currentTrack.info.length;
    if (queue && queue.length > 0) {
        for (const t of queue) {
            if (t.info.length) totalDuration += t.info.length;
        }
    }

    // --- Header ---
    container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
            `### 📜 Queue\n` +
            `-# ${totalTracks} track${totalTracks !== 1 ? "s" : ""} · ${formatDuration(totalDuration)} total`
        )
    );

    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));

    // --- Now Playing ---
    if (currentTrack) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                "**🎶 Now Playing**\n\n" +
                `**${(currentTrack.info.title || "Unknown").substring(0, 50)}**\n` +
                `-# ${(currentTrack.info.author || "Unknown Artist").substring(0, 30)} · ${formatDuration(currentTrack.info.length)}`
            )
        );
        container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
    }

    // --- Queue tracks (numbered like Command Browser) ---
    if (!queue || queue.length === 0) {
        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                "**Up Next**\n\n" +
                "-# *No upcoming tracks in queue*"
            )
        );
    } else {
        const start = page * pageSize;
        const end = Math.min(start + pageSize, queue.length);

        let queueText = "**Up Next**\n\n";
        for (let i = start; i < end; i++) {
            const t = queue[i];
            const duration = formatDuration(t.info.length);
            queueText += `**${i + 1}.** ${(t.info.title || "Unknown").substring(0, 45)}\n`;
            queueText += `-# ${(t.info.author || "?").substring(0, 25)} · \`${duration}\`\n\n`;
        }

        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(queueText.trim())
        );
    }

    // --- Pagination ---
    if (totalPages > 1) {
        container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));

        container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
                `-# Page ${page + 1} of ${totalPages} · ${totalTracks} tracks`
            )
        );

        const paginationRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`queue_first`)
                .setEmoji("⏮")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(page === 0),
            new ButtonBuilder()
                .setCustomId(`queue_prev`)
                .setEmoji("◀️")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(page === 0),
            new ButtonBuilder()
                .setCustomId(`queue_page_info`)
                .setLabel(`${page + 1}/${totalPages}`)
                .setStyle(ButtonStyle.Primary)
                .setDisabled(true),
            new ButtonBuilder()
                .setCustomId(`queue_next`)
                .setEmoji("▶️")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(page >= totalPages - 1),
            new ButtonBuilder()
                .setCustomId(`queue_last`)
                .setEmoji("⏭")
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(page >= totalPages - 1)
        );

        container.addActionRowComponents(paginationRow);
    }

    return container;
}

function capitalize(str) {
    if (!str) return "None";
    return str.charAt(0).toUpperCase() + str.slice(1);
}

module.exports = {
    getSpotifyEmoji,
    createNowPlayingContainer,
    createCouldNotPlayEmbed,
    createErrorEmbed,
    createOwnedSessionElsewherePayload,
    getCouldNotPlayDescription,
    createQueueContainer,
    formatDuration,
    safeArtworkUrl,
};
