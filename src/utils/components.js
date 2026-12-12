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
    getTrackAnnouncementUrl,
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
const YOUTUBE_EMOJI_NAME = "yt";
const APPLE_MUSIC_EMOJI_NAME = "applemusic";
const SPOTIFY_EMOJIS = {
    euphie_main: "1577304720496791685",
    euphie_1: "1577326588801061076",
    euphie_2: "1577326655926444103",
    euphie_3: "1577326703686983812",
    euphie_4: "1577326783064449095",
};
const YOUTUBE_EMOJIS = {
    euphie_main: "1577636637867905084",
    euphie_1: "1577636907859443872",
    euphie_2: "1577636972585951322",
    euphie_3: "1577637025761202237",
    euphie_4: "1577637090370256979",
};
const APPLE_MUSIC_EMOJIS = {
    euphie_main: "1579677761344372876",
    euphie_1: "1579677532670664704",
    euphie_2: "1579677871214170214",
    euphie_3: "837244414531076106",
    euphie_4: "1579677996577464411",
};

const BOT_USER_IDS = {
    "1561215064613068810": "1577304720496791685", // Euphie
    "1561221189970567380": "1577326588801061076", // Euphie (1)
    "1561215584358895758": "1577326655926444103", // Euphie (2)
};

function formatEmoji(name, id) {
    return `<:${name}:${id}>`;
}

function getTrackSourceEmoji(client = null, player = null, track = null) {
    const info = track?.info || {};
    const sourceName = String(info.sourceName || "").toLowerCase();
    const trackUri = String(info.uri || "");
    const appleMusicSource =
        ["applemusic", "apple-music", "apple music"].includes(sourceName) ||
        /^https?:\/\/(?:www\.)?music\.apple\.com\//i.test(trackUri);
    const youtubeSource =
        sourceName === "youtube" ||
        sourceName === "youtube music" ||
        /^(?:https?:\/\/)?(?:(?:www|m|music)\.)?youtube\.com\/|^(?:https?:\/\/)?youtu\.be\//i.test(
            trackUri
        );
    const preferSpotify =
        Boolean(info.preferSpotifyDisplay) && Boolean(getSpotifyTrackUrl(track));
    const emojiName = appleMusicSource
        ? APPLE_MUSIC_EMOJI_NAME
        : youtubeSource && !preferSpotify
          ? YOUTUBE_EMOJI_NAME
          : SPOTIFY_EMOJI_NAME;
    const emojiIds = appleMusicSource
        ? APPLE_MUSIC_EMOJIS
        : youtubeSource && !preferSpotify
          ? YOUTUBE_EMOJIS
          : SPOTIFY_EMOJIS;

    // Prefer the per-bot ID so every Euphie uses its own emoji.
    if (client?.botId && emojiIds[client.botId]) {
        return formatEmoji(emojiName, emojiIds[client.botId]);
    }

    if (client?.application?.emojis?.cache) {
        const appEmoji = client.application.emojis.cache.find(
            (emoji) => emoji.name === emojiName
        );
        if (appEmoji) return formatEmoji(emojiName, appEmoji.id);
    }

    if (client?.emojis?.cache) {
        const guildEmoji = client.emojis.cache.find(
            (emoji) => emoji.name === emojiName
        );
        if (guildEmoji) return formatEmoji(emojiName, guildEmoji.id);
    }

    if (
        !youtubeSource &&
        !appleMusicSource &&
        client?.user?.id &&
        BOT_USER_IDS[client.user.id]
    ) {
        return formatEmoji(emojiName, BOT_USER_IDS[client.user.id]);
    }

    if (player?.voiceChannel) {
        try {
            const coordinator = require("./mongoCoordinator");
            const sessionOwner = coordinator.getSessionOwner(player.voiceChannel);
            if (sessionOwner && emojiIds[sessionOwner]) {
                return formatEmoji(emojiName, emojiIds[sessionOwner]);
            }
        } catch (_) {}
    }

    return formatEmoji(emojiName, emojiIds.euphie_main);
}

function getTrackSourceEmojiSeparator() {
    return "\u00a0 ";
}

function getTrackSourceEmojiIconUrl(client = null, player = null, track = null) {
    const emoji = getTrackSourceEmoji(client, player, track);
    const match = emoji.match(/^<(a?):[a-zA-Z0-9_]+:(\d+)>$/);
    if (!match) return null;

    return `https://cdn.discordapp.com/emojis/${match[2]}.${match[1] ? "gif" : "png"}?size=64`;
}

/**
 * Create the "Now Playing" container using Components V2
 * Format for .fmbot scrobbling: "<:platform:emoji> Started playing [Song Title by Artist](Spotify URL)"
 * No image, just the embed message
 */
function createNowPlayingContainer(track, player, guildData, musicardBuffer, client = null) {
    const container = new ContainerBuilder();
    const { title, artist } = getSpotifyTrackDisplayParts(track);

    const activeClient = client || player?.node?.riffy?.client || player?.client || null;
    const sourceEmoji = getTrackSourceEmoji(activeClient, player, track);
    const trackUrl = getTrackAnnouncementUrl(track);
    const escapedTitle = title.replace(/[\[\]]/g, "\\$&").slice(0, 512);
    const escapedArtist = artist
        ? artist.replace(/[\[\]]/g, "\\$&").slice(0, 256)
        : null;
    const displayText = escapedArtist
        ? `**${escapedTitle}** **by** **${escapedArtist}**`
        : `**${escapedTitle}**`;

    const emojiSeparator = getTrackSourceEmojiSeparator(track);
    let messageContent = `${sourceEmoji}${emojiSeparator}Started playing ${displayText}`;
    if (trackUrl) {
        messageContent = `${sourceEmoji}${emojiSeparator}Started playing [${displayText}](${trackUrl})`;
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

function createOwnedSessionElsewherePayload(voiceChannelId = null) {
    const sessionLocation = voiceChannelId
        ? `<#${voiceChannelId}>`
        : "another voice channel";
    const embed = new EmbedBuilder()
        .setColor(0xed4245)
        .setDescription(
            `You already own a session in ${sessionLocation}, use the join command if you want it here instead!`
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

const NOTICE_COLOR_INFO = 0x2b2d31;
const NOTICE_COLOR_ERROR = 0xed4245;
const NOTICE_COLOR_SUCCESS = 0x57f287;

function noticeEmbed(content, color = NOTICE_COLOR_INFO) {
    return new EmbedBuilder()
        .setColor(color)
        .setDescription(String(content ?? "\u200b").slice(0, 4096));
}

function noticePayload(content, color = NOTICE_COLOR_INFO) {
    return { embeds: [noticeEmbed(content, color)] };
}

const NOTICE_PING_PATTERN = /<@!?&?\d{17,20}>|@everyone|@here/;
const INVISIBLE_CHARS = /[\u200b-\u200d\ufeff]/g;

function guessNoticeColor(text) {
    const trimmed = String(text).trimStart();
    if (/^[❌⚠️🚫⛔]/u.test(trimmed)) return NOTICE_COLOR_ERROR;
    if (/^[✅🎉🎊]/u.test(trimmed)) return NOTICE_COLOR_SUCCESS;
    return NOTICE_COLOR_INFO;
}

/**
 * Converts a reply payload that only carries `content` text into an embed
 * payload, preserving flags/components/etc. Payloads that already have
 * embeds, polls, attachments-only content, empty/invisible text, or
 * intentional pings are returned unchanged.
 */
function embedifyPayload(payload) {
    if (payload == null) return payload;
    if (typeof payload === "string") {
        const visible = payload.replace(INVISIBLE_CHARS, "").trim();
        if (!visible || visible.length > 4000 || NOTICE_PING_PATTERN.test(payload)) {
            return payload;
        }
        return noticePayload(payload, guessNoticeColor(payload));
    }
    if (typeof payload !== "object" || Array.isArray(payload)) return payload;
    if (payload.embeds?.length || payload.poll || payload.content == null) {
        return payload;
    }
    const text = String(payload.content);
    const visible = text.replace(INVISIBLE_CHARS, "").trim();
    if (!visible || visible.length > 4000 || NOTICE_PING_PATTERN.test(text)) {
        return payload;
    }
    const { content, ...rest } = payload;
    return { ...rest, embeds: [noticeEmbed(text, guessNoticeColor(text))] };
}

module.exports = {
    getTrackSourceEmoji,
    getTrackSourceEmojiSeparator,
    getTrackSourceEmojiIconUrl,
    createNowPlayingContainer,
    createCouldNotPlayEmbed,
    createErrorEmbed,
    createOwnedSessionElsewherePayload,
    getCouldNotPlayDescription,
    createQueueContainer,
    formatDuration,
    safeArtworkUrl,
    noticeEmbed,
    noticePayload,
    embedifyPayload,
    NOTICE_COLOR_INFO,
    NOTICE_COLOR_ERROR,
    NOTICE_COLOR_SUCCESS,
};
