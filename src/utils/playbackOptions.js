const BOOLEAN_OPTIONS = new Set([
    "all",
    "view",
    "restart",
    "keep-position",
    "upcoming",
    "shuffle",
    "reverse",
    "insert",
    "now",
    "search",
    "remove",
    "single",
    "select",
]);

const OPTIONAL_VALUE_OPTIONS = new Set(["location", "country"]);

const SEARCH_TYPE_SOURCES = {
    soundcloud: "scsearch",
    spotify: "spsearch",
    deezer: "dzsearch",
    "apple-music": "amsearch",
    tidal: "tdsearch",
};

const OPTION_DESCRIPTIONS = {
    sort: "Sort tracks by title, author, or length",
    start: "Start tracks at this time",
    end: "End tracks at this time",
    page: "Select a playlist page (100 tracks per page)",
    shuffle: "Shuffle tracks before queueing",
    reverse: "Reverse tracks before queueing",
    insert: "Insert tracks after the currently playing track",
    now: "Play tracks immediately",
    search: "Show all search results",
    remove: "Remove tracks after they have played",
    all: "Queue all results",
    view: "Display the saved queue without resuming it",
    restart: "Restart playback with the reordered queue",
    "keep-position": "Keep the current track position while shuffling",
    upcoming: "Only reorder upcoming tracks",
    single: "Queue only one track",
    select: "Choose a track from a playlist",
    "search-type": "Choose soundcloud, spotify, deezer, apple-music, or tidal",
};

function parseFlagArguments(args, allowedOptions) {
    const allowed = new Set(allowedOptions);
    const query = [];
    const options = {};
    const words = Array.isArray(args) ? args : [];
    const sourceFlags = {
        soundcloud: "soundcloud",
        spotify: "spotify",
        deezer: "deezer",
        "apple-music": "apple-music",
        tidal: "tidal",
    };

    for (let index = 0; index < words.length; index++) {
        const word = String(words[index] || "");
        const match = word.match(/^--([a-z][a-z-]*)(?:=(.*))?$/i);
        if (!match) {
            query.push(word);
            continue;
        }

        const name = match[1].toLowerCase();
        const inlineValue = match[2];
        if (allowed.has("search-type") && sourceFlags[name]) {
            options["search-type"] = sourceFlags[name];
            continue;
        }
        if (!allowed.has(name)) {
            return { query, options, error: `Unknown option \`--${name}\`.` };
        }

        if (BOOLEAN_OPTIONS.has(name)) {
            if (inlineValue === undefined) {
                options[name] = true;
                continue;
            }
            if (/^(?:true|yes|on|1)$/i.test(inlineValue)) {
                options[name] = true;
            } else if (/^(?:false|no|off|0)$/i.test(inlineValue)) {
                options[name] = false;
            } else {
                return {
                    query,
                    options,
                    error: `Option \`--${name}\` accepts only true or false.`,
                };
            }
            continue;
        }

        let value = inlineValue;
        if (value === undefined) {
            const next = words[index + 1];
            if (next && !String(next).startsWith("--")) {
                value = String(next);
                index++;
                if (
                    ["start", "end"].includes(name) &&
                    /^\d+(?:\.\d+)?[smh]$/i.test(value) &&
                    /^\d+(?:\.\d+)?s$/i.test(String(words[index + 1] || ""))
                ) {
                    value += ` ${words[++index]}`;
                }
            }
        } else if (
            ["start", "end"].includes(name) &&
            /^\d+(?:\.\d+)?[smh]$/i.test(value) &&
            /^\d+(?:\.\d+)?s$/i.test(String(words[index + 1] || ""))
        ) {
            value += ` ${words[++index]}`;
        }
        if (value === undefined && OPTIONAL_VALUE_OPTIONS.has(name)) {
            options[name] = true;
            continue;
        }
        if (value === undefined || value === "") {
            return { query, options, error: `Option \`--${name}\` needs a value.` };
        }
        options[name] = name === "page" ? Number(value) : String(value);
        if (name === "page" && (!Number.isInteger(options.page) || options.page < 1)) {
            return { query, options, error: "Option `--page` must be a positive whole number." };
        }
    }

    return { query, options, error: null };
}

function readSlashOptions(interaction, allowedOptions) {
    const options = {};
    const commandOptions = interaction.options;
    for (const name of allowedOptions) {
        let value = null;
        if (BOOLEAN_OPTIONS.has(name)) {
            value = commandOptions?.getBoolean?.(name);
        } else if (name === "page") {
            value = commandOptions?.getInteger?.(name);
        } else {
            value = commandOptions?.getString?.(name);
        }
        if (value !== null && value !== undefined) options[name] = value;
    }
    return options;
}

function readPlaybackArguments(interaction, allowedOptions, queryOption = "query") {
    let query = interaction.queryOverride || "";
    let options = {};
    let error = null;

    if (!interaction.queryOverride && Array.isArray(interaction.args)) {
        const parsed = parseFlagArguments(interaction.args, allowedOptions);
        query = parsed.query.join(" ").trim();
        options = parsed.options;
        error = parsed.error;
    } else if (!interaction.queryOverride) {
        query = queryOption
            ? interaction.options?.getString?.(queryOption) || ""
            : "";
        options = readSlashOptions(interaction, allowedOptions);
    }

    return {
        query: String(query || "").trim(),
        options: { ...options, ...(interaction.playbackOptions || {}) },
        error,
    };
}

function addPlaybackSlashOptions(builder, allowedOptions) {
    for (const name of allowedOptions) {
        const description = OPTION_DESCRIPTIONS[name] || `Use the ${name} option`;
        if (BOOLEAN_OPTIONS.has(name)) {
            builder.addBooleanOption((option) =>
                option.setName(name).setDescription(description)
            );
        } else if (name === "page") {
            builder.addIntegerOption((option) =>
                option
                    .setName(name)
                    .setDescription(description)
                    .setMinValue(1)
            );
        } else {
            builder.addStringOption((option) =>
                option.setName(name).setDescription(description)
            );
        }
    }
    return builder;
}

function parseTimeToMs(value) {
    const text = String(value || "").trim().toLowerCase();
    if (!text) return null;

    if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000;
    if (/^\d+(?:\.\d+)?(?::\d+(?:\.\d+)?){1,2}$/.test(text)) {
        const parts = text.split(":").map(Number);
        const partCount = parts.length;
        const seconds = parts.pop();
        const minutes = parts.pop();
        const hours = parts.pop() || 0;
        if (seconds >= 60 || (partCount === 3 && minutes >= 60)) return null;
        return (hours * 3600 + minutes * 60 + seconds) * 1000;
    }

    const matches = [...text.matchAll(/(\d+(?:\.\d+)?)\s*([hms])/g)];
    if (!matches.length || matches.map((match) => match[0]).join("").replace(/\s/g, "") !== text.replace(/\s/g, "")) {
        return null;
    }
    const multipliers = { h: 3600000, m: 60000, s: 1000 };
    return matches.reduce(
        (total, match) => total + Number(match[1]) * multipliers[match[2]],
        0
    );
}

function preparePlaybackTracks(tracks, options = {}) {
    let prepared = [...tracks];
    if (options.page != null) {
        const page = Number(options.page);
        if (!Number.isInteger(page) || page < 1) {
            return { tracks: [], error: "Option `--page` must be a positive whole number." };
        }
        prepared = prepared.slice((page - 1) * 100, page * 100);
    }

    if (options.sort) {
        const sort = String(options.sort).toLowerCase();
        if (!["title", "author", "length"].includes(sort)) {
            return { tracks: [], error: "Option `--sort` must be `title`, `author`, or `length`." };
        }
        prepared.sort((a, b) => {
            if (sort === "length") {
                return (Number(a.info?.length) || 0) - (Number(b.info?.length) || 0);
            }
            const left = sort === "author" ? a.info?.author : a.info?.title;
            const right = sort === "author" ? b.info?.author : b.info?.title;
            return String(left || "").localeCompare(String(right || ""));
        });
    }

    if (options.shuffle) {
        for (let index = prepared.length - 1; index > 0; index--) {
            const swapIndex = Math.floor(Math.random() * (index + 1));
            [prepared[index], prepared[swapIndex]] = [prepared[swapIndex], prepared[index]];
        }
    }
    if (options.reverse) prepared.reverse();
    if (options.single) prepared = prepared.slice(0, 1);
    if (!prepared.length) {
        return { tracks: [], error: "No tracks were found for the selected page or options." };
    }

    const startMs = options.start == null ? null : parseTimeToMs(options.start);
    const endMs = options.end == null ? null : parseTimeToMs(options.end);
    if (options.start != null && startMs === null) {
        return { tracks: [], error: "Option `--start` needs a valid time such as `30s` or `1:10`." };
    }
    if (options.end != null && endMs === null) {
        return { tracks: [], error: "Option `--end` needs a valid time such as `3m` or `3:30`." };
    }
    if (startMs !== null && endMs !== null && endMs <= startMs) {
        return { tracks: [], error: "Option `--end` must be later than `--start`." };
    }

    for (const track of prepared) {
        const length = Number(track.info?.length) || 0;
        if (startMs !== null && length && startMs >= length) {
            return { tracks: [], error: `The start time must be before the end of **${track.info?.title || "the track"}**.` };
        }
        if (endMs !== null && length && endMs > length) {
            return { tracks: [], error: `The end time must be within **${track.info?.title || "the track"}**.` };
        }
        if (startMs !== null || endMs !== null || options.remove) {
            track.info.playbackOptions = {
                ...(startMs !== null ? { startMs } : {}),
                ...(endMs !== null ? { endMs } : {}),
                ...(options.remove ? { removeAfterPlayed: true } : {}),
            };
        }
    }

    return { tracks: prepared, error: null };
}

function enqueuePlaybackTracks(player, tracks, options = {}) {
    if (options.insert || options.now) {
        player.queue.splice(0, 0, ...tracks);
    } else {
        for (const track of tracks) player.queue.add(track);
    }
    if (
        options.now &&
        (player.playing || player.paused || player._euphireActiveTrack)
    ) {
        player.stop();
    }
}

function shuffleQueueSegment(queue, startIndex, protectedTrack = null) {
    const segment = queue.slice(startIndex);
    const protectedIndex = segment.indexOf(protectedTrack);
    if (protectedIndex !== -1) segment.splice(protectedIndex, 1);

    for (let index = segment.length - 1; index > 0; index--) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [segment[index], segment[swapIndex]] = [
            segment[swapIndex],
            segment[index],
        ];
    }

    if (protectedIndex !== -1) {
        segment.splice(protectedIndex, 0, protectedTrack);
    }
    queue.splice(startIndex, queue.length - startIndex, ...segment);
}

function getSearchSource(searchType, fallback = "spsearch") {
    return SEARCH_TYPE_SOURCES[String(searchType || "").toLowerCase()] || fallback;
}

module.exports = {
    addPlaybackSlashOptions,
    enqueuePlaybackTracks,
    getSearchSource,
    parseFlagArguments,
    parseTimeToMs,
    preparePlaybackTracks,
    readPlaybackArguments,
    shuffleQueueSegment,
};
