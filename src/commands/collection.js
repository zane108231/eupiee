const crypto = require("crypto");
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    SlashCommandBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
} = require("discord.js");
const { getDB, isDBConnected } = require("../utils/database");
const { getAllValidPrefixes } = require("../utils/prefixStore");
const { canUseMusicAction, buildMissingPermissionResponse } = require("../utils/permissions");
const { startIfIdle } = require("../utils/playback");
const coordinator = require("../utils/mongoCoordinator");
const { resolveSpotifyTrackAudio } = require("../utils/search");
const {
    getSpotifyPlaylistId,
    getSpotifyPlaylistTracks,
} = require("../utils/spotifyPlaylistSearch");

const MAX_TRACKS = 500;
const MAX_CSV_BYTES = 4 * 1024 * 1024;
const fallbackCollections = new Map();
const fallbackShares = new Map();
let indexesPromise = null;

const COMMAND_ALIASES = {
    clone: ["collection clone", "collectionclone", "playlist clone", "playlistclone"],
    delete: ["collection delete", "collectiondelete", "playlist delete", "playlistdelete"],
    import: ["collection import"],
    merge: ["collection merge", "collectionmerge", "playlist merge", "playlistmerge"],
    list: ["collections", "collection list", "playlist list", "playlists"],
    create: ["collection create", "collectioncreate", "playlist create", "playlistcreate"],
    save: ["collection save", "collectionsave", "playlist save", "playlistsave"],
    load: ["collection load", "collection play", "collectionload", "collectionplay", "playlist load", "playlistload"],
    copy: ["collection copy", "collectioncopy", "playlist copy", "playlistcopy"],
    share: ["collection share", "collectionshare", "playlist share", "playlistshare"],
    removeShareCode: [
        "collection remove share code",
        "collection remove sharecode",
        "collectionremovesharecode",
        "playlist remove share code",
        "playlist remove sharecode",
        "playlistremovesharecode",
    ],
    shareCodes: [
        "collection share codes",
        "collection sharecodes",
        "collectionsharecodes",
        "playlist share codes",
        "playlist sharecodes",
        "playlistsharecodes",
    ],
    view: ["collection view", "collectionview", "playlist view", "playlistview"],
    rename: ["collection rename", "collectionrename", "playlist rename", "playlistrename"],
    add: ["collection add", "collectionadd", "playlist add", "playlistadd"],
    addCurrent: ["collection add current", "collectionaddcurrent", "playlist add current", "playlistaddcurrent"],
    addUnique: [
        "collection add unique",
        "collectionadd unique",
        "playlist add unique",
        "playlistadd unique",
    ],
    remove: ["collection remove", "collectionremove", "playlist remove", "playlistremove"],
};

const ACTION_BY_SUBCOMMAND = {
    clone: "clone",
    delete: "delete",
    import: "import",
    merge: "merge",
    list: "list",
    create: "create",
    save: "save",
    load: "load",
    copy: "copy",
    share: "share",
    "remove-share-code": "removeShareCode",
    "share-codes": "shareCodes",
    view: "view",
    rename: "rename",
    add: "add",
    "add-current": "addCurrent",
    "add-unique": "addUnique",
    remove: "remove",
};

const aliases = Object.values(COMMAND_ALIASES).flat();
const prefixAliases = Object.entries(COMMAND_ALIASES)
    .flatMap(([action, names]) => names.map((name) => ({ action, name })))
    .sort((a, b) => b.name.length - a.name.length);

function collectionStore() {
    if (!isDBConnected()) return null;
    const db = getDB();
    if (!indexesPromise) {
        indexesPromise = Promise.all([
            db.collection("savedCollections").createIndex(
                { userId: 1, normalizedName: 1 },
                { unique: true }
            ),
            db.collection("collectionShares").createIndex(
                { code: 1 },
                { unique: true }
            ),
            db.collection("collectionShares").createIndex({ collectionId: 1 }),
        ]).catch((error) => {
            indexesPromise = null;
            throw error;
        });
    }
    return indexesPromise.then(() => db.collection("savedCollections"));
}

function parsePrefixArguments(invocation) {
    const raw = invocation.args || "";
    const options = {};
    for (const option of ["shuffle", "insert", "now", "remove", "reverse", "single", "select", "all"]) {
        const expression = new RegExp(`(?:^|\\s)--${option}(?=\\s|$)`, "i");
        options[option] = expression.test(raw);
    }
    const sortFlag = raw.match(
        /(?:^|\s)--sort(?:=([^\s]*)|\s+(?!-)([^\s]+))?(?=\s|$)/i
    );
    const sortValue = sortFlag && (sortFlag[1] || sortFlag[2]);
    if (sortValue && !["title", "author", "length"].includes(sortValue.toLowerCase())) {
        options.error = "Option `--sort` must be `title`, `author`, or `length`.";
    }
    options.sort = sortFlag
        ? String(sortValue || "title").toLowerCase()
        : false;
    options.author = /(?:^|\s)--author\b/i.test(raw);
    const pageFlag = raw.match(
        /(?:^|\s)--page(?:=([^\s]*)|\s+(?!-)([^\s]+))?(?=\s|$)/i
    );
    const pageValue = pageFlag && (pageFlag[1] || pageFlag[2]);
    if (pageFlag) {
        const page = Number(pageValue);
        if (!Number.isInteger(page) || page < 1) {
            options.error = "Option `--page` must be a positive whole number.";
        } else {
            options.page = page;
        }
    }
    options.action = invocation.action;
    options.args = raw
        .replace(/(?:^|\s)--author\b/gi, " ")
        .replace(/(?:^|\s)--page(?:=[^\s]*|\s+(?!-)[^\s]+)?(?=\s|$)/gi, " ")
        .replace(/(?:^|\s)--sort(?:=[^\s]*|\s+(?!-)[^\s]+)?(?=\s|$)/gi, " ")
        .replace(/(?:^|\s)--(?:shuffle|insert|now|remove|reverse|single|select|all)(?=\s|$)/gi, " ")
        .trim();
    return options;
}

function stripOuterQuotes(value) {
    const text = String(value || "").trim();
    if (
        (text.startsWith('"') && text.endsWith('"')) ||
        (text.startsWith("'") && text.endsWith("'"))
    ) {
        return text.slice(1, -1).trim();
    }
    return text;
}

function normalizedName(name) {
    return stripOuterQuotes(name).replace(/\s+/g, " ").toLowerCase();
}

async function promptChoice(interaction, prompt, choices, customId) {
    const options = choices.slice(0, 25);
    if (!options.length) return null;
    const menu = new StringSelectMenuBuilder()
        .setCustomId(customId)
        .setPlaceholder("Select a collection")
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(
            options.map((choice, index) =>
                new StringSelectMenuOptionBuilder()
                    .setLabel(choice.name.slice(0, 100))
                    .setDescription(`${choice.tracks.length} track(s)`.slice(0, 100))
                    .setValue(String(index))
            )
        );
    const response = await interaction.reply({
        content: prompt,
        components: [new ActionRowBuilder().addComponents(menu)],
        fetchReply: true,
    });
    const message = response || (await interaction.fetchReply?.());
    if (!message?.awaitMessageComponent) {
        throw new Error("Could not open the collection selection menu.");
    }
    const selection = await message.awaitMessageComponent({
        filter: (component) =>
            component.user.id === interaction.user.id &&
            component.customId === customId,
        time: 60_000,
    });
    await selection.update({
        content: `Selected **${options[Number(selection.values[0])].name}**.`,
        components: [],
    });
    return options[Number(selection.values[0])];
}

function cleanName(name) {
    const value = stripOuterQuotes(name).replace(/\s+/g, " ");
    if (!value || value.length > 100) {
        throw new Error("Collection names must be between 1 and 100 characters.");
    }
    return value;
}

async function getCollections(userId) {
    const collection = await collectionStore();
    if (collection) return collection.find({ userId }).sort({ name: 1 }).toArray();
    return Array.from(fallbackCollections.values())
        .filter((entry) => entry.userId === userId)
        .sort((a, b) => a.name.localeCompare(b.name));
}

async function getCollection(userId, name) {
    const key = normalizedName(name);
    if (!key) return null;
    const collection = await collectionStore();
    if (collection) return collection.findOne({ userId, normalizedName: key });
    return (
        Array.from(fallbackCollections.values()).find(
            (entry) => entry.userId === userId && entry.normalizedName === key
        ) || null
    );
}

async function saveCollection(document) {
    const collection = await collectionStore();
    document.updatedAt = Date.now();
    if (collection) {
        await collection.updateOne(
            { id: document.id },
            { $set: document },
            { upsert: true }
        );
    } else {
        fallbackCollections.set(document.id, document);
    }
    return document;
}

async function createCollection(userId, name, tracks = []) {
    const safeName = cleanName(name);
    if (await getCollection(userId, safeName)) {
        throw new Error(`You already have a collection named **${safeName}**.`);
    }
    const now = Date.now();
    return saveCollection({
        id: crypto.randomUUID(),
        userId,
        name: safeName,
        normalizedName: normalizedName(safeName),
        tracks: tracks.slice(0, MAX_TRACKS),
        createdAt: now,
        updatedAt: now,
    });
}

async function deleteCollection(document) {
    const collection = await collectionStore();
    if (collection) {
        await collection.deleteOne({ id: document.id, userId: document.userId });
        await getDB().collection("collectionShares").deleteMany({
            collectionId: document.id,
        });
    } else {
        fallbackCollections.delete(document.id);
        for (const [code, share] of fallbackShares) {
            if (share.collectionId === document.id) fallbackShares.delete(code);
        }
    }
}

async function removePlayedCollectionTrack(userId, collectionId, key) {
    const collection = await collectionStore();
    let document;
    if (collection) {
        document = await collection.findOne({ id: collectionId, userId });
    } else {
        document = fallbackCollections.get(collectionId);
        if (document?.userId !== userId) document = null;
    }
    if (!document) return false;

    const index = document.tracks.findIndex((track) => trackKey(track) === key);
    if (index === -1) return false;
    document.tracks.splice(index, 1);
    await saveCollection(document);
    return true;
}

async function getShare(code) {
    const key = String(code || "").trim().toLowerCase();
    if (!key) return null;
    const collection = await collectionStore();
    let share;
    if (collection) {
        share = await getDB().collection("collectionShares").findOne({
            code: key,
        });
        if (!share) return null;
        return {
            share,
            collection: await collection.findOne({ id: share.collectionId }),
        };
    }
    share = fallbackShares.get(key);
    if (!share) return null;
    return { share, collection: fallbackCollections.get(share.collectionId) || null };
}

async function createShare(document) {
    const collection = await collectionStore();
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = crypto.randomBytes(6).toString("base64url").toLowerCase();
        const share = {
            code,
            collectionId: document.id,
            ownerId: document.userId,
            createdAt: Date.now(),
        };
        if (collection) {
            try {
                await getDB().collection("collectionShares").insertOne(share);
                return share;
            } catch (error) {
                if (error.code !== 11000) throw error;
            }
        } else if (!fallbackShares.has(code)) {
            fallbackShares.set(code, share);
            return share;
        }
    }
    throw new Error("Could not create a unique share code. Please try again.");
}

async function getSharesForCollection(document) {
    const collection = await collectionStore();
    if (collection) {
        return getDB()
            .collection("collectionShares")
            .find({ collectionId: document.id })
            .sort({ createdAt: 1 })
            .toArray();
    }
    return Array.from(fallbackShares.values()).filter(
        (share) => share.collectionId === document.id
    );
}

async function removeShare(share) {
    const collection = await collectionStore();
    if (collection) {
        await getDB().collection("collectionShares").deleteOne({ code: share.code });
    } else {
        fallbackShares.delete(share.code);
    }
}

function trackToRecord(track) {
    const info = track?.info || {};
    return {
        uri: info.uri || null,
        identifier: info.identifier || null,
        title: info.spotifyTitle || info.displayTitle || info.title || "Unknown track",
        author: info.spotifyArtist || info.displayAuthor || info.author || "Unknown artist",
        length: Number(info.length) || 0,
        sourceName: info.sourceName || null,
        artworkUrl: info.spotifyArtworkUrl || info.artworkUrl || info.thumbnail || null,
    };
}

function trackKey(track) {
    return String(track?.uri || track?.identifier || `${track?.title}:${track?.author}`)
        .trim()
        .toLowerCase();
}

function shuffleTracks(tracks) {
    for (let index = tracks.length - 1; index > 0; index--) {
        const target = Math.floor(Math.random() * (index + 1));
        [tracks[index], tracks[target]] = [tracks[target], tracks[index]];
    }
}

function makeEmbed(description, color = 0x2b2d31) {
    return new EmbedBuilder().setColor(color).setDescription(description.slice(0, 4000));
}

async function reply(interaction, text, color = 0x2b2d31, components = []) {
    const payload =
        typeof text === "string"
            ? { embeds: [makeEmbed(text, color)], components }
            : { ...text, components: text.components || components };
    if (interaction.replied || interaction.deferred) {
        return interaction.editReply(payload);
    }
    return interaction.reply(payload);
}

function tokenize(value) {
    const tokens = [];
    const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let match;
    while ((match = pattern.exec(String(value || "")))) {
        tokens.push(match[1] ?? match[2] ?? match[3]);
    }
    return tokens;
}

function getPrefixInvocation(interaction) {
    const content = interaction.message?.content;
    if (!content) return null;
    const prefixes = getAllValidPrefixes(
        interaction.guild?.id,
        interaction.user?.id
    ).sort((a, b) => b.length - a.length);
    const prefix =
        prefixes.find((candidate) =>
            content.slice(0, candidate.length).toLowerCase() ===
            candidate.toLowerCase()
        ) || (content.toLowerCase().startsWith("e!") ? "e!" : null);
    if (!prefix) return null;
    const input = content.slice(prefix.length).trim();
    for (const alias of prefixAliases) {
        const expression = new RegExp(
            `^${alias.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}(?:\\s+|$)`,
            "i"
        );
        const match = input.match(expression);
        if (match) {
            return {
                action: alias.action,
                args: input.slice(match[0].length).trim(),
            };
        }
    }
    return { action: "list", args: input.replace(/^collection\b/i, "").trim() };
}

function parseSlashArguments(interaction, action) {
    const readString = (name) => {
        try {
            return interaction.options.getString(name);
        } catch {
            return null;
        }
    };
    const readBoolean = (name) => {
        try {
            return interaction.options.getBoolean(name) || false;
        } catch {
            return false;
        }
    };
    const readInteger = (name) => {
        try {
            return interaction.options.getInteger(name);
        } catch {
            return null;
        }
    };
    const readAttachment = (name) => {
        try {
            return interaction.options.getAttachment(name);
        } catch {
            return null;
        }
    };
    return {
        name: readString("name"),
        newName: readString("new_name"),
        target: readString("target"),
        code: readString("code"),
        tracks: readString("tracks"),
        source: readString("source"),
        destination: readString("destination"),
        url: readString("url"),
        file: readAttachment("file"),
        all: readBoolean("all"),
        author: readString("author"),
        page: readInteger("page") || readString("page"),
        sort: readString("sort") || (readBoolean("sort") ? "title" : false),
        shuffle: readBoolean("shuffle"),
        insert: readBoolean("insert"),
        now: readBoolean("now"),
        remove: readBoolean("remove"),
        reverse: readBoolean("reverse"),
        single: readBoolean("single"),
        select: readBoolean("select"),
        action,
    };
}

function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (quoted && character === '"' && text[index + 1] === '"') {
            cell += '"';
            index++;
        } else if (character === '"') {
            quoted = !quoted;
        } else if (!quoted && character === ",") {
            row.push(cell.trim());
            cell = "";
        } else if (!quoted && (character === "\n" || character === "\r")) {
            if (character === "\r" && text[index + 1] === "\n") index++;
            row.push(cell.trim());
            if (row.some(Boolean)) rows.push(row);
            row = [];
            cell = "";
        } else {
            cell += character;
        }
    }
    if (quoted) throw new Error("The CSV file contains an unclosed quoted field.");
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push(row);
    return rows;
}

function csvQueries(text) {
    const rows = parseCsv(text);
    if (!rows.length) return [];
    const header = rows[0].map((cell) => cell.toLowerCase());
    const urlIndex = header.findIndex((cell) =>
        /^(url|uri|link|track url|track uri)$/.test(cell)
    );
    const titleIndex = header.findIndex((cell) =>
        /^(title|track|track name|song|name)$/.test(cell)
    );
    const artistIndex = header.findIndex((cell) =>
        /^(artist|artists|artist name|track artist|author)$/.test(cell)
    );
    const hasHeader = urlIndex !== -1 || titleIndex !== -1 || artistIndex !== -1;
    const dataRows = hasHeader ? rows.slice(1) : rows;
    return dataRows
        .map((cells) => {
            const urlCell = urlIndex >= 0 ? cells[urlIndex] : null;
            const url =
                urlCell ||
                cells.find((cell) => /^(?:https?:\/\/|spotify:)/i.test(cell));
            if (url) return url;
            const title = titleIndex >= 0 ? cells[titleIndex] : cells[0];
            const artist = artistIndex >= 0 ? cells[artistIndex] : cells[1];
            return [title, artist].filter(Boolean).join(" ");
        })
        .filter(Boolean)
        .slice(0, MAX_TRACKS);
}

function getPlayer(interaction, client) {
    const voiceChannelId = interaction.member?.voice?.channel?.id;
    if (!voiceChannelId) return null;
    const owner = coordinator.resolveSessionOwner(
        voiceChannelId,
        interaction.guild
    );
    if (owner) {
        const ownerClient = coordinator.getClient(owner);
        const player = ownerClient?.riffy?.players?.get(interaction.guildId);
        if (player?.voiceChannel === voiceChannelId) {
            return { player, client: ownerClient };
        }
    }
    for (const candidate of coordinator.getAllClients()) {
        const player = candidate.riffy?.players?.get(interaction.guildId);
        if (player?.voiceChannel === voiceChannelId) {
            return { player, client: candidate };
        }
    }
    const player = client.riffy?.players?.get(interaction.guildId);
    return player?.voiceChannel === voiceChannelId ? { player, client } : null;
}

function queueTracks(player) {
    return Array.from(player.queue || []);
}

async function resolveTrack(riffy, query, requester) {
    const result = await riffy.resolve({ query, requester });
    const track = result?.tracks?.[0];
    if (!track) return null;
    const audioTrack = await resolveSpotifyTrackAudio(riffy, track, requester);
    if (audioTrack) audioTrack.info.requester = requester;
    return audioTrack;
}

async function getByNameOrCode(userId, value) {
    const own = await getCollection(userId, value);
    if (own) return own;
    const shared = await getShare(value);
    return shared?.collection || null;
}

function collectionListText(collections) {
    if (!collections.length) return "You do not have any saved collections yet.";
    return collections
        .slice(0, 30)
        .map((collection) => `**${collection.name}** — ${collection.tracks.length} track(s)`)
        .join("\n");
}

function sortCollectionTracks(tracks, sort) {
    if (!sort) return tracks;
    const mode = sort === true ? "title" : String(sort).toLowerCase();
    const compare =
        mode === "author"
            ? (a, b) => String(a.author || "").localeCompare(String(b.author || ""))
            : mode === "length"
              ? (a, b) => (Number(a.length) || 0) - (Number(b.length) || 0)
              : (a, b) => String(a.title || "").localeCompare(String(b.title || ""));
    return tracks.sort(compare);
}

function collectionTracksText(document, { reverse = false, sort = false } = {}) {
    let tracks = [...(document.tracks || [])];
    sortCollectionTracks(tracks, sort);
    if (reverse) tracks.reverse();
    if (!tracks.length) return `**${document.name}** is empty.`;
    const shown = tracks.slice(0, 25);
    const lines = shown.map(
        (track, index) =>
            `**${index + 1}.** ${track.title} — ${track.author}`
    );
    if (tracks.length > shown.length) {
        lines.push(`…and ${tracks.length - shown.length} more track(s).`);
    }
    return `**${document.name}** · ${tracks.length} track(s)\n${lines.join("\n")}`;
}

async function findCollectionAndRemainder(userId, text) {
    const input = String(text || "").trim();
    const collections = await getCollections(userId);
    const match = collections
        .filter((document) =>
            input.toLowerCase().startsWith(document.name.toLowerCase())
        )
        .sort((a, b) => b.name.length - a.name.length)[0];
    if (match) {
        return {
            collection: match,
            remainder: input.slice(match.name.length).trim(),
        };
    }
    const tokens = tokenize(input);
    return {
        collection: await getCollection(userId, tokens[0]),
        remainder: tokens.slice(1).join(" "),
    };
}

function parseSelectors(text, queueLength) {
    const selected = new Set();
    const terms = tokenize(text).filter((term) => !term.startsWith("--"));
    for (const term of terms) {
        if (/^\d+(?:-\d+)?$/.test(term)) {
            const [start, end = start] = term.split("-").map(Number);
            for (let index = Math.max(1, start); index <= Math.min(queueLength, end); index++) {
                selected.add(index - 1);
            }
        }
    }
    return selected;
}

function getSlashAction(interaction) {
    try {
        const subcommand = interaction.options.getSubcommand(false);
        return ACTION_BY_SUBCOMMAND[subcommand] || null;
    } catch {
        return null;
    }
}

function addStringOption(subcommand, name, description, required = true) {
    subcommand.addStringOption((option) =>
        option.setName(name).setDescription(description).setRequired(required)
    );
}

function addSortOption(subcommand, description) {
    subcommand.addStringOption((option) =>
        option
            .setName("sort")
            .setDescription(description)
            .addChoices(
                { name: "title", value: "title" },
                { name: "author", value: "author" },
                { name: "length", value: "length" }
            )
    );
}

function buildCommandData() {
    const data = new SlashCommandBuilder()
        .setName("collection")
        .setDescription("Create, manage, share, and play saved collections");

    data.addSubcommand((subcommand) => {
        subcommand.setName("clone").setDescription("Clone one of your collections");
        addStringOption(subcommand, "name", "Collection to clone");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("delete").setDescription("Delete a saved collection");
        addStringOption(subcommand, "name", "Collection to delete");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("import").setDescription("Import a Groovy playlist CSV");
        addStringOption(subcommand, "url", "CSV URL", false);
        subcommand.addAttachmentOption((option) =>
            option.setName("file").setDescription("CSV attachment").setRequired(false)
        );
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("merge").setDescription("Merge two of your collections");
        addStringOption(subcommand, "source", "Collection to merge from");
        addStringOption(subcommand, "destination", "Collection to merge into", false);
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("list").setDescription("Show your saved collections");
        addStringOption(subcommand, "name", "Optional collection to view", false);
        addSortOption(subcommand, "Sort tracks by title, author, or length");
        subcommand.addBooleanOption((option) =>
            option.setName("reverse").setDescription("Reverse track order")
        );
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("create").setDescription("Create an empty collection");
        addStringOption(subcommand, "name", "New collection name");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("save").setDescription("Save the current queue");
        addStringOption(subcommand, "name", "Collection name");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("load").setDescription("Queue and play a collection");
        addStringOption(subcommand, "name", "Collection name or share code", false);
        addSortOption(subcommand, "Sort tracks by title, author, or length");
        for (const [optionName, description] of [
            ["shuffle", "Shuffle tracks before queueing"],
            ["insert", "Insert tracks after the currently playing track"],
            ["now", "Play the collection immediately"],
            ["remove", "Remove each track from the collection after it plays"],
            ["reverse", "Reverse track order before queueing"],
            ["single", "Queue only one track"],
            ["select", "Choose one track from the collection"],
        ]) {
            subcommand.addBooleanOption((option) =>
                option.setName(optionName).setDescription(description)
            );
        }
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("copy").setDescription("Copy a collection using its share code");
        addStringOption(subcommand, "code", "Share code");
        addStringOption(subcommand, "name", "Name for your copy");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("share").setDescription("Create a share code");
        addStringOption(subcommand, "name", "Collection name");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("remove-share-code").setDescription("Remove share code(s)");
        addStringOption(subcommand, "target", "Collection name or share code");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("share-codes").setDescription("List a collection's share codes");
        addStringOption(subcommand, "name", "Collection name");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("view").setDescription("View a shared collection");
        addStringOption(subcommand, "code", "Share code");
        addSortOption(subcommand, "Sort tracks by title, author, or length");
        subcommand.addBooleanOption((option) =>
            option.setName("reverse").setDescription("Reverse track order")
        );
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("rename").setDescription("Rename a saved collection");
        addStringOption(subcommand, "name", "Current collection name");
        addStringOption(subcommand, "new_name", "New collection name", false);
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("add").setDescription("Add queue tracks or links to a collection");
        addStringOption(subcommand, "name", "Collection name");
        addStringOption(subcommand, "tracks", "Queue positions or track URLs", false);
        subcommand.addIntegerOption((option) =>
            option
                .setName("page")
                .setDescription("Select a page of queue tracks")
                .setMinValue(1)
        );
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("add-current").setDescription("Add the current track");
        addStringOption(subcommand, "name", "Collection name");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("add-unique").setDescription("Add queue tracks not already saved");
        addStringOption(subcommand, "name", "Collection name");
        return subcommand;
    });
    data.addSubcommand((subcommand) => {
        subcommand.setName("remove").setDescription("Remove tracks from a collection");
        addStringOption(subcommand, "name", "Collection name");
        addStringOption(subcommand, "tracks", "Positions or track title", false);
        subcommand.addBooleanOption((option) =>
            option.setName("all").setDescription("Remove every track")
        );
        addStringOption(subcommand, "author", "Remove tracks by this artist", false);
        return subcommand;
    });
    return data;
}

async function importCsv(interaction, client, args) {
    const attachment =
        args.file ||
        interaction.message?.attachments?.first?.() ||
        null;
    const url = args.url || (!attachment ? args.name || args.args : null);
    if (!attachment && !url) {
        return reply(interaction, "Attach a CSV file or provide a CSV URL.\nUsage: `collection import url | attachment`", 0xed4245);
    }

    let csvText;
    let suggestedName;
    if (attachment) {
        if (Number(attachment.size) > MAX_CSV_BYTES) {
            throw new Error("CSV files must be 4 MB or smaller.");
        }
        const response = await fetch(attachment.url);
        if (!response.ok) throw new Error(`Could not download the attachment (HTTP ${response.status}).`);
        csvText = await response.text();
        suggestedName = attachment.name;
    } else {
        let parsedUrl;
        try {
            parsedUrl = new URL(url);
        } catch {
            throw new Error("Provide a valid CSV URL or attach a CSV file.");
        }
        if (!["http:", "https:"].includes(parsedUrl.protocol)) {
            throw new Error("CSV URLs must use HTTP or HTTPS.");
        }
        const response = await fetch(parsedUrl, {
            signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error(`Could not download the CSV (HTTP ${response.status}).`);
        const contentLength = Number(response.headers.get("content-length")) || 0;
        if (contentLength > MAX_CSV_BYTES) throw new Error("CSV files must be 4 MB or smaller.");
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > MAX_CSV_BYTES) throw new Error("CSV files must be 4 MB or smaller.");
        csvText = bytes.toString("utf8");
        suggestedName = decodeURIComponent(parsedUrl.pathname.split("/").pop() || "Imported collection");
    }

    const queries = csvQueries(csvText);
    if (!queries.length) throw new Error("The CSV did not contain any track rows.");
    if (!interaction.deferred && !interaction.replied) {
        if (!interaction.replied && !interaction.deferred) {
            await interaction.deferReply();
        } else {
            await interaction.editReply({
                content: "Loading collection tracks...",
                components: [],
            });
        }
    }
    const tracks = [];
    for (const query of queries) {
        const track = await resolveTrack(client.riffy, query, interaction.user);
        if (track) tracks.push(trackToRecord(track));
    }
    if (!tracks.length) throw new Error("No playable tracks could be resolved from the CSV.");
    const importedName = String(suggestedName || "Imported collection")
        .replace(/\.csv$/i, "")
        .replace(/[_-]+/g, " ")
        .trim() || "Imported collection";
    let name = importedName;
    let suffix = 2;
    while (await getCollection(interaction.user.id, name)) {
        name = `${importedName} (${suffix++})`;
    }
    await createCollection(interaction.user.id, name, tracks);
    return reply(interaction, `Imported **${tracks.length}** track(s) into **${name}**.`);
}

async function addQueueTracks(interaction, client, document, selectors, { unique = false, currentOnly = false, page = null } = {}) {
    const session = getPlayer(interaction, client);
    if (!session) {
        return reply(interaction, "Join the active music voice channel to access its queue.", 0xed4245);
    }
    const { player, client: playerClient } = session;
    if (!(await canUseMusicAction(interaction.member, player, "add playlist"))) {
        return reply(interaction, buildMissingPermissionResponse("add playlist", "session"));
    }
    if (page != null && !selectors) {
        return reply(
            interaction,
            "Provide a Spotify playlist URL to use the `--page` option.",
            0xed4245
        );
    }
    const queue = queueTracks(player);
    let sourceTracks = currentOnly
        ? player.current ? [player.current] : []
        : queue;
    if (unique) {
        const known = new Set(document.tracks.map(trackKey));
        sourceTracks = sourceTracks.filter((track) => !known.has(trackKey(track)));
    } else if (selectors) {
        const availableQueue = currentOnly
            ? player.current ? [player.current] : []
            : queue;
        const positions = parseSelectors(selectors, availableQueue.length);
        sourceTracks = availableQueue.filter((track, index) => positions.has(index));
    }

    const records = sourceTracks.map(trackToRecord);
    if (selectors) {
        const numericPositions = parseSelectors(selectors, queue.length);
        const queryTokens = tokenize(selectors).filter(
            (term) => !/^\d+(?:-\d+)?$/.test(term) && !term.startsWith("--")
        );
        const linkQueries = queryTokens.filter((term) => /^https?:\/\//i.test(term));
        if (
            page != null &&
            !linkQueries.some((query) => getSpotifyPlaylistId(query))
        ) {
            return reply(
                interaction,
                "Option `--page` only applies when adding tracks from a Spotify playlist URL.",
                0xed4245
            );
        }
        const queries = linkQueries.length
            ? linkQueries
            : numericPositions.size
              ? []
              : queryTokens.length
                ? [queryTokens.join(" ")]
                : [];
        if (
            queries.length &&
            !interaction.replied &&
            !interaction.deferred
        ) {
            await interaction.deferReply();
        }
        for (const query of queries) {
            if (getSpotifyPlaylistId(query)) {
                const playlistTracks = await getSpotifyPlaylistTracks(query);
                const selectedPage = Number(page) || 1;
                const pageTracks = playlistTracks.slice(
                    (selectedPage - 1) * 100,
                    selectedPage * 100
                );
                for (const playlistTrack of pageTracks) {
                    const resolvedTrack = await resolveTrack(
                        playerClient.riffy,
                        playlistTrack.uri ||
                            `${playlistTrack.title || ""} ${playlistTrack.author || ""}`.trim(),
                        interaction.user
                    );
                    if (resolvedTrack) records.push(trackToRecord(resolvedTrack));
                }
                continue;
            }
            const track = await resolveTrack(playerClient.riffy, query, interaction.user);
            if (track) records.push(trackToRecord(track));
        }
    }
    if (!records.length) {
        return reply(interaction, currentOnly ? "There is no current track to add." : "No matching tracks were found in the queue.", 0xed4245);
    }
    const known = new Set(document.tracks.map(trackKey));
    const additions = [];
    for (const track of records) {
        const key = trackKey(track);
        if (unique && known.has(key)) continue;
        additions.push(track);
        if (unique) known.add(key);
    }
    if (document.tracks.length + additions.length > MAX_TRACKS) {
        return reply(interaction, `Collections can contain up to ${MAX_TRACKS} tracks.`, 0xed4245);
    }
    document.tracks.push(...additions);
    await saveCollection(document);
    return reply(interaction, `Added **${additions.length}** track(s) to **${document.name}**.`);
}

async function selectTracks(interaction, records, singleOnly = false) {
    if (!records.length) return [];
    const token = crypto.randomUUID();
    const pageCount = singleOnly ? Math.ceil(records.length / 25) : 1;
    let page = 0;
    const buildComponents = () => {
        const offset = page * 25;
        const selectMenu = new StringSelectMenuBuilder()
            .setCustomId(`collection-select-${token}`)
            .setPlaceholder(singleOnly ? "Select one track to play" : "Select tracks to remove")
            .setMinValues(1)
            .setMaxValues(singleOnly ? 1 : Math.min(records.length, 25))
            .addOptions(
                records.slice(offset, offset + 25).map((track, index) =>
                    new StringSelectMenuOptionBuilder()
                        .setLabel(`${offset + index + 1}. ${track.title}`.slice(0, 100))
                        .setDescription(track.author.slice(0, 100))
                        .setValue(String(index))
                )
            );
        const rows = [new ActionRowBuilder().addComponents(selectMenu)];
        if (singleOnly && pageCount > 1) {
            rows.push(
                new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`collection-select-prev-${token}`)
                        .setLabel("Previous")
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(page === 0),
                    new ButtonBuilder()
                        .setCustomId(`collection-select-next-${token}`)
                        .setLabel("Next")
                        .setStyle(ButtonStyle.Secondary)
                        .setDisabled(page === pageCount - 1)
                )
            );
        }
        return rows;
    };
    const response = await interaction.reply({
        content: singleOnly
            ? `Select one track to play${pageCount > 1 ? ` (page 1/${pageCount})` : ""}:`
            : "Select tracks to remove from the collection:",
        components: buildComponents(),
        fetchReply: true,
    });
    const message = response || (await interaction.fetchReply?.());
    if (!message?.awaitMessageComponent) {
        throw new Error("Could not open the track selection menu.");
    }
    while (true) {
        const selection = await message.awaitMessageComponent({
            filter: (component) =>
                component.user.id === interaction.user.id &&
                component.customId.includes(token),
            time: 60_000,
        });
        if (selection.isButton?.()) {
            page += selection.customId.includes("-next-") ? 1 : -1;
            page = Math.max(0, Math.min(pageCount - 1, page));
            await selection.update({
                content: `Select one track to play (page ${page + 1}/${pageCount}):`,
                components: buildComponents(),
            });
            continue;
        }
        const offset = page * 25;
        const selected = selection.values
            .map((value) => records[offset + Number(value)])
            .filter(Boolean);
        await selection.update({
            content: `Selected **${selected.length}** track(s).`,
            components: [],
        });
        return selected;
    }
}

async function executeAction(interaction, client, args) {
    const userId = interaction.user.id;
    const input = args.args || "";
    switch (args.action) {
        case "create": {
            const document = await createCollection(userId, args.name || input);
            return reply(interaction, `Created the empty collection **${document.name}**.`);
        }
        case "list": {
            const name = args.name || input;
            if (name) {
                const document = await getCollection(userId, name);
                if (!document) return reply(interaction, `I could not find a collection named **${name}**.`, 0xed4245);
                return reply(interaction, collectionTracksText(document, {
                    sort: args.sort,
                    reverse: args.reverse,
                }));
            }
            const collections = await getCollections(userId);
            if (args.sort) collections.sort((a, b) => a.name.localeCompare(b.name));
            if (args.reverse) collections.reverse();
            return reply(interaction, collectionListText(collections));
        }
        case "delete": {
            const document = await getCollection(userId, args.name || input);
            if (!document) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            await deleteCollection(document);
            return reply(interaction, `Deleted **${document.name}**.`);
        }
        case "clone": {
            const source = await getCollection(userId, args.name || input);
            if (!source) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            const baseName = `${source.name} copy`;
            let name = baseName;
            let suffix = 2;
            while (await getCollection(userId, name)) name = `${baseName} (${suffix++})`;
            await createCollection(userId, name, source.tracks);
            return reply(interaction, `Cloned **${source.name}** as **${name}**.`);
        }
        case "save": {
            const session = getPlayer(interaction, client);
            if (!session) return reply(interaction, "Join the active music voice channel before saving its queue.", 0xed4245);
            const tracks = [
                ...(session.player.current ? [session.player.current] : []),
                ...queueTracks(session.player),
            ].map(trackToRecord);
            if (!tracks.length) return reply(interaction, "There are no tracks in the current queue to save.", 0xed4245);
            if (tracks.length > MAX_TRACKS) return reply(interaction, `Collections can contain up to ${MAX_TRACKS} tracks.`, 0xed4245);
            const name = cleanName(args.name || input);
            const existing = await getCollection(userId, name);
            if (existing) {
                existing.tracks = tracks.slice(0, MAX_TRACKS);
                await saveCollection(existing);
                return reply(interaction, `Saved **${tracks.length}** track(s), replacing **${existing.name}**.`);
            }
            await createCollection(userId, name, tracks);
            return reply(interaction, `Saved **${tracks.length}** track(s) as **${name}**.`);
        }
        case "share": {
            const document = await getCollection(userId, args.name || input);
            if (!document) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            const share = await createShare(document);
            return reply(interaction, `Share code for **${document.name}**: \`${share.code}\``);
        }
        case "shareCodes": {
            const document = await getCollection(userId, args.name || input);
            if (!document) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            const shares = await getSharesForCollection(document);
            return reply(interaction, shares.length
                ? `Share codes for **${document.name}**:\n${shares.map((share) => `\`${share.code}\``).join("\n")}`
                : `**${document.name}** does not have any share codes.`);
        }
        case "removeShareCode": {
            const target = args.target || input;
            const document = await getCollection(userId, target);
            if (document) {
                const shares = await getSharesForCollection(document);
                for (const share of shares) await removeShare(share);
                return reply(interaction, `Removed **${shares.length}** share code(s) from **${document.name}**.`);
            }
            const found = await getShare(target);
            if (!found || found.share.ownerId !== userId) return reply(interaction, "I could not find a share code you own.", 0xed4245);
            await removeShare(found.share);
            return reply(interaction, `Removed share code \`${found.share.code}\`.`);
        }
        case "copy": {
            const code = args.code || tokenize(input)[0];
            const name = args.name || tokenize(input).slice(1).join(" ");
            const shared = await getShare(code);
            if (!shared?.collection) return reply(interaction, "That share code is invalid or has been removed.", 0xed4245);
            const document = await createCollection(userId, name, shared.collection.tracks);
            return reply(interaction, `Copied **${shared.collection.name}** as **${document.name}**.`);
        }
        case "view": {
            const code = args.code || input;
            const shared = await getShare(code);
            if (!shared?.collection) return reply(interaction, "That share code is invalid or has been removed.", 0xed4245);
            return reply(interaction, collectionTracksText(shared.collection, {
                sort: args.sort,
                reverse: args.reverse,
            }));
        }
        case "rename": {
            const parsed = args.name
                ? { collection: await getCollection(userId, args.name), remainder: args.newName || "" }
                : await findCollectionAndRemainder(userId, input);
            const document = parsed.collection;
            if (!document) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            let newName = parsed.remainder;
            if (!newName) {
                await reply(interaction, `Reply with the new name for **${document.name}**.`, 0x2b2d31);
                if (!interaction.channel?.createMessageCollector) {
                    throw new Error("A new name is required when using slash commands: provide the `new_name` option.");
                }
                const collector = interaction.channel.createMessageCollector({
                    filter: (message) => message.author.id === userId && !message.author.bot,
                    time: 60_000,
                    max: 1,
                });
                const response = await new Promise((resolve) => {
                    collector.on("collect", resolve);
                    collector.on("end", (messages) => resolve(messages.first() || null));
                });
                if (!response) return reply(interaction, "Rename cancelled because no new name was provided.", 0xed4245);
                newName = response.content;
            }
            const safeName = cleanName(newName);
            if (await getCollection(userId, safeName)) return reply(interaction, `You already have a collection named **${safeName}**.`, 0xed4245);
            document.name = safeName;
            document.normalizedName = normalizedName(safeName);
            await saveCollection(document);
            return reply(interaction, `Renamed the collection to **${safeName}**.`);
        }
        case "merge": {
            let sourceName = args.source;
            let destinationName = args.destination;
            if (!sourceName) {
                [sourceName, destinationName] = input.split(/\s+\|\s+/);
            }
            const source = await getCollection(userId, sourceName);
            let destination = destinationName ? await getCollection(userId, destinationName) : null;
            if (source && !destination) {
                destination = await promptChoice(
                    interaction,
                    `Select the collection to merge **${source.name}** into:`,
                    (await getCollections(userId)).filter((entry) => entry.id !== source.id),
                    `collection-merge-${userId}`
                );
            }
            if (!source || !destination) return reply(interaction, "I could not find two different saved collections to merge.", 0xed4245);
            if (source.id === destination.id) return reply(interaction, "Choose two different collections.", 0xed4245);
            const known = new Set(destination.tracks.map(trackKey));
            const additions = source.tracks.filter((track) => {
                const key = trackKey(track);
                if (known.has(key)) return false;
                known.add(key);
                return true;
            });
            if (destination.tracks.length + additions.length > MAX_TRACKS) return reply(interaction, `Collections can contain up to ${MAX_TRACKS} tracks.`, 0xed4245);
            destination.tracks.push(...additions);
            await saveCollection(destination);
            return reply(interaction, `Merged **${source.name}** into **${destination.name}** (${additions.length} new track(s)).`);
        }
        case "add":
        case "addCurrent":
        case "addUnique": {
            const parsed = args.name
                ? { collection: await getCollection(userId, args.name), remainder: args.tracks || "" }
                : await findCollectionAndRemainder(userId, input);
            if (!parsed.collection) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            return addQueueTracks(interaction, client, parsed.collection, parsed.remainder, {
                currentOnly: args.action === "addCurrent",
                unique: args.action === "addUnique",
                page: args.page,
            });
        }
        case "remove": {
            const parsed = args.name
                ? { collection: await getCollection(userId, args.name), remainder: args.tracks || "" }
                : await findCollectionAndRemainder(userId, input);
            const document = parsed.collection;
            if (!document) return reply(interaction, "I could not find that saved collection.", 0xed4245);
            const allMatches = args.all || /(?:^|\s)--all(?:\s|$)/i.test(parsed.remainder);
            const selectorText = parsed.remainder
                .replace(/(?:^|\s)--author\b/gi, " ")
                .replace(/(?:^|\s)--all\b/gi, " ")
                .trim();
            const cleanedSelector = stripOuterQuotes(selectorText);
            if (allMatches && !cleanedSelector && !args.author) {
                const removed = document.tracks.length;
                document.tracks = [];
                await saveCollection(document);
                return reply(interaction, `Removed **${removed}** track(s) from **${document.name}**.`);
            }
            if (!cleanedSelector && !args.author) {
                const selected = await selectTracks(interaction, document.tracks);
                if (!selected.length) return reply(interaction, `**${document.name}** has no tracks to remove.`, 0xed4245);
                const selectedRecords = new Set(selected);
                const before = document.tracks.length;
                document.tracks = document.tracks.filter(
                    (track) => !selectedRecords.has(track)
                );
                await saveCollection(document);
                return reply(interaction, `Removed **${before - document.tracks.length}** track(s) from **${document.name}**.`);
            }
            const selectedPositions = parseSelectors(cleanedSelector, document.tracks.length);
            let removed;
            if (args.author || /--author\b/i.test(parsed.remainder)) {
                const author = typeof args.author === "string" ? args.author : cleanedSelector;
                const needle = String(author || "").trim().toLowerCase();
                const remaining = document.tracks.filter(
                    (track) => !String(track.author).toLowerCase().includes(needle)
                );
                const matches = document.tracks.filter(
                    (track) => String(track.author).toLowerCase().includes(needle)
                );
                if (allMatches) {
                    removed = document.tracks.length - remaining.length;
                    document.tracks = remaining;
                } else if (matches.length) {
                    document.tracks.splice(document.tracks.indexOf(matches[0]), 1);
                    removed = 1;
                } else {
                    removed = 0;
                }
            } else if (selectedPositions.size) {
                const before = document.tracks.length;
                document.tracks = document.tracks.filter(
                    (_, index) => !selectedPositions.has(index)
                );
                removed = before - document.tracks.length;
            } else {
                const needle = cleanedSelector.toLowerCase();
                if (!needle) return reply(interaction, "Provide track positions, a title, an author, or `--all`.", 0xed4245);
                const matches = document.tracks.filter((track) =>
                    `${track.title} ${track.author}`.toLowerCase().includes(needle)
                );
                if (allMatches) {
                    const remaining = document.tracks.filter((track) =>
                        !`${track.title} ${track.author}`.toLowerCase().includes(needle)
                    );
                    removed = document.tracks.length - remaining.length;
                    document.tracks = remaining;
                } else if (matches.length) {
                    document.tracks.splice(document.tracks.indexOf(matches[0]), 1);
                    removed = 1;
                } else {
                    removed = 0;
                }
            }
            await saveCollection(document);
            return reply(interaction, `Removed **${removed}** track(s) from **${document.name}**.`);
        }
        case "load": {
            const collectionName = args.name || input;
            let document = collectionName
                ? await getByNameOrCode(userId, collectionName)
                : null;
            if (!document && !collectionName) {
                document = await promptChoice(
                    interaction,
                    "Select a collection to load:",
                    await getCollections(userId),
                    `collection-load-${userId}`
                );
            }
            if (!document) return reply(interaction, "I could not find that collection. Provide its name or a share code.\nUsage: `collection load collection name | share code`", 0xed4245);
            const session = getPlayer(interaction, client);
            if (!session) return reply(interaction, "Join a voice channel with an active music session to load a collection.", 0xed4245);
            if (!(await canUseMusicAction(interaction.member, session.player, "add playlist"))) {
                return reply(interaction, buildMissingPermissionResponse("add playlist", "session"));
            }
            let records = [...document.tracks];
            sortCollectionTracks(records, args.sort);
            if (args.reverse) records.reverse();
            if (args.shuffle) shuffleTracks(records);
            if (args.select) {
                records = await selectTracks(interaction, records, true);
            } else if (args.single) {
                records = records.slice(0, 1);
            }
            if (!records.length) return reply(interaction, `**${document.name}** has no tracks to load.`, 0xed4245);

            await interaction.deferReply();
            const resolved = [];
            for (let offset = 0; offset < records.length; offset += 4) {
                const batch = await Promise.all(
                    records.slice(offset, offset + 4).map(async (record) => {
                        const track = await resolveTrack(
                            session.client.riffy,
                            record.uri || `${record.title} ${record.author}`,
                            interaction.user
                        );
                        if (track && args.remove) {
                            track.info.playbackOptions = {
                                ...track.info.playbackOptions,
                                removeFromCollection: {
                                    collectionId: document.id,
                                    userId: document.userId,
                                    trackKey: trackKey(record),
                                },
                            };
                        }
                        return track;
                    })
                );
                resolved.push(...batch.filter(Boolean));
            }
            if (!resolved.length) throw new Error("No tracks in this collection could be played.");
            const player = session.player;
            if (args.insert || args.now) {
                player.queue.splice(0, 0, ...resolved);
            } else {
                for (const track of resolved) player.queue.add(track);
            }
            await startIfIdle(player);
            if (args.now && player.current && player.playing) {
                player.stop();
            }
            return reply(interaction, `Queued **${resolved.length}** track(s) from **${document.name}**${args.remove ? "; each track will be removed from the collection after it plays" : ""}.`);
        }
        case "import":
            return importCsv(interaction, client, args);
        default:
            return reply(interaction, "Unknown collection command.", 0xed4245);
    }
}

module.exports = {
    aliases,
    data: buildCommandData(),
    primaryOnly: true,
    removePlayedCollectionTrack,
    async execute(interaction, client) {
        const prefixInvocation = getPrefixInvocation(interaction);
        let action = prefixInvocation?.action || getSlashAction(interaction) || "list";
        const args = prefixInvocation
            ? parsePrefixArguments(prefixInvocation)
            : parseSlashArguments(interaction, action);
        try {
            if (args.error) {
                return await reply(interaction, args.error, 0xed4245);
            }
            await executeAction(interaction, client, args);
        } catch (error) {
            console.error(`[euphire] Collection command failed (${action}):`, error);
            const message = error?.message || "An unexpected error occurred.";
            await reply(interaction, message, 0xed4245);
        }
    },
};
