const {
    SlashCommandBuilder,
    MessageFlags,
    EmbedBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
} = require("discord.js");
const { getPrefix } = require("../utils/prefixStore");
const { AVAILABLE_PERMISSIONS } = require("../utils/permissions");
const { getGuildData } = require("../utils/mongoGuildData");
const { getServerSettings } = require("../utils/serverSettings");

const SETTING_OPTION_DEFINITIONS = [
    "`--server` - force the command to use server-wide properties",
    "`--session` - force the command to use the current voice-channel session (default when in a voice channel)",
    "`--self` - force the command to use your personal properties (default outside a voice channel)",
];
const SETTING_OPTIONS = ["--server", "--self", "--session"];
const PERMISSION_OPTION_DEFINITIONS = [
    "`server` - force the command to use server-wide permissions",
    "`self` - force the command to use your own permissions",
    "`session` - force the command to use the session permissions",
    "Only the active session owner or DJ can change rules while in the active voice channel; server admin status does not grant access",
    "Permission changes cannot be queued while offline",
];
const PERMISSION_OPTIONS = ["--server", "--self", "--session"];

function settingHelp(
    name,
    desc,
    usage,
    examples,
    aliases,
    templateVariables,
    detailDescription
) {
    return {
        name,
        desc,
        usage,
        examples,
        aliases,
        options: SETTING_OPTIONS,
        optionDefinitions: SETTING_OPTION_DEFINITIONS,
        templateVariables,
        detailDescription,
        detailFormat: "setting",
    };
}

function permissionHelp(name, desc, usage, examples, aliases, includePermissions = false) {
    return {
        name,
        desc,
        usage,
        examples,
        aliases,
        optionDefinitions: PERMISSION_OPTION_DEFINITIONS,
        options: PERMISSION_OPTIONS,
        includePermissions,
        detailFormat: "permission",
    };
}

// Help directory pages for the supported commands.
const HELP_PAGES = [
    {
        page: 1,
        title: "Meta",
        description: "Meta commands related to the bot",
        sections: [
            {
                name: "Getting Started",
                commands: [
                    { name: "help", desc: "Help command", usage: "help [command | page]" },
                    { name: "about", desc: "Get some information about the bot", usage: "about" },
                ],
            },
            {
                name: "Information",
                commands: [
                    { name: "ping", desc: "Get my ping to Discord", usage: "ping" },
                    { name: "profile", desc: "View your music listening statistics profile card", usage: "profile [user]" },
                    { name: "prefix list", desc: "Get all available prefixes", usage: "prefix list" },
                ],
            },
        ],
    },
    {
        page: 2,
        title: "Playback",
        description: "Commands used for playing",
        sections: [
            {
                name: "Commands",
                commands: [
                    { name: "autoplay toggle", desc: "Toggle autoplay", usage: "autoplay toggle" },
                    { name: "play", desc: "Queue a track or playlist from a search term or URL", usage: "play <search term or URL>", aliases: ["p"] },
                    { name: "playrecent", desc: "Browse and play one of your recently played tracks", usage: "playrecent" },
                    { name: "radio", desc: "Search and play from a radio station", usage: "radio <station or stream URL>" },
                    { name: "resumesession", desc: "Resume your saved music session after the bot asks you", usage: "resumesession" },
                    { name: "join", desc: "Make me join your voice channel", usage: "join", aliases: ["summon"] },
                    { name: "leave", desc: "Make me leave the voice channel", usage: "leave", aliases: ["stop", "dc"] },
                    { name: "albumsearch", desc: "Search and queue a Spotify album", usage: "albumsearch <album or artist>" },
                    { name: "playlistsearch", desc: "Play a Spotify playlist from its URL", usage: "playlistsearch <Spotify playlist URL>" },
                    { name: "search", desc: "Search Spotify tracks and choose one to play", usage: "search <track or artist>" },
                    { name: "insert", desc: "Insert a track right after the one that is currently playing", usage: "insert <track>", aliases: ["ins"] },
                    { name: "playleave", desc: "Play a track and leave when the queue finishes", usage: "playleave <track or URL>" },
                    { name: "playlistselect", desc: "Select and queue a single track from a playlist by URL", usage: "playselect <playlist URL>", aliases: ["playselect"] },
                    { name: "playingsingle", desc: "Queue a single track from a playlist by URL", usage: "playingsingle <playlist URL> [track number]" },
                ],
            },
        ],
    },
    {
        page: 3,
        title: "Track State",
        description: "Commands used for updating the state of the current track",
        sections: [
            {
                name: "Commands",
                commands: [
                    { name: "backward", desc: "Wind the track backwards", usage: "backward [time]" },
                    { name: "end time", desc: "Set the end position of the current track", usage: "end time <time>" },
                    { name: "forward", desc: "Wind the track forwards", usage: "forward [time]" },
                    { name: "pause", desc: "Pause the current session", usage: "pause" },
                    { name: "resume", desc: "Resume playing the current track", usage: "resume" },
                    { name: "start time", desc: "Set the start position of the current track", usage: "start time <time>" },
                    { name: "volume", desc: "Change the volume", usage: "volume <0-200>", aliases: ["vol", "v"] },
                    { name: "wind to", desc: "Wind to the desired position in the track", usage: "wind to <time>" },
                ],
            },
            {
                name: "Audio Filters",
                commands: [
                    {
                        name: "8d",
                        desc: "Applies an 8D audio effect, speed can be set anywhere between 1.0-10.0, the default speed is 2.5 (should take 8 seconds for 1 rotation)",
                        usage: "8d <speed>",
                        detailFormat: "audio-filter",
                        optionDefinitions: [
                            "`--add` - Combine this filter with any previous enabled filters",
                        ],
                        options: ["--add"],
                        sessionPermission: "`audio_filter` - Required to execute the command",
                        examples: ["8d", "8d 5", "8d off"],
                        aliases: ["eightd", "8d audio"],
                    },
                    {
                        name: "bassboost",
                        desc: "Set the bass boost strength",
                        usage: "bassboost <level>",
                        detailFormat: "audio-filter",
                        optionDefinitions: [
                            "`--add` - Combine this filter with any previous enabled filters",
                        ],
                        options: ["--add"],
                        sessionPermission: "`audio_filter` - Required to execute the command",
                        examples: [
                            "bassboost default",
                            "bassboost soft",
                            "bassboost hard",
                            "bassboost extreme",
                            "bassboost unbearable",
                        ],
                        aliases: ["bass boost", "bb"],
                    },
                ],
            },
        ],
    },
    {
        page: 4,
        title: "Queue State",
        description: "Commands used for updating the state of the queue",
        sections: [
            { name: "Index", commands: [
                    { name: "next", desc: "Go to the next track in the queue", usage: "next" },
                    { name: "skip", desc: "Skip the current track", aliases: ["s"] },
                    { name: "skip to", desc: "Skip to the desired track", usage: "skip to <position>" },
                    { name: "previous", desc: "Go to the previous track in the queue", usage: "previous" },
                    { name: "vote skip", desc: "Vote to skip the current track, same as skip but forces a vote", usage: "vote skip" },
                ] },
            { name: "Repeat", commands: [
                    { name: "rewind", desc: "Rewind the current track", usage: "rewind <time>", aliases: ["seek"] },
                    { name: "restart queue", desc: "Restart the queue", usage: "restart queue" },
                    { name: "repeat queue", desc: "Repeat the queue", usage: "repeat queue" },
                    { name: "repeat current", desc: "Repeat the current track", usage: "repeat current" },
                    { name: "repeat disable", desc: "Disable any repeating which is currently enabled", usage: "repeat disable" },
                ] },
            { name: "Options", commands: [
                    { name: "select random", desc: "Select tracks in the queue at random", usage: "select random" },
                    { name: "shuffle repeat", desc: "Shuffle the queue every time it repeats", usage: "shuffle repeat" },
                    { name: "remove after played", desc: "Remove tracks after they have been played", usage: "remove after played" },
                ] },
            { name: "Other", commands: [
                    { name: "sort", desc: "Sort the queue", usage: "sort <sort type> <start over>" },
                    { name: "move", desc: "Move a track in the queue", usage: "move <from> <to>" },
                    { name: "swap", desc: "Swap the position of two tracks", usage: "swap <position> <position>" },
                    { name: "reverse", desc: "Reverse the current queue", usage: "reverse" },
                    { name: "shuffle", desc: "Shuffle the queue", usage: "shuffle", aliases: ["mix"] },
                    { name: "reorder", desc: "Order the queue by the specified option", usage: "reorder <title | length | requester> [reverse]" },
                    { name: "mass move", desc: "Move multiple tracks in the queue", usage: "mass move <positions> <destination>" },
                ] },
        ],
    },
    {
        page: 5,
        title: "Queue State Remove",
        description: "Commands used to remove tracks from the queue",
        sections: [
            { name: "Commands", commands: [
                    { name: "clear", desc: "Remove all the tracks from the queue", usage: "clear" },
                    { name: "remove", desc: "Remove a track from the queue", usage: "remove <position>", aliases: ["rm", "delete"] },
                    { name: "mass remove", desc: "Remove multiple tracks from the queue", usage: "mass remove <positions>" },
                    { name: "remove last", desc: "Remove the last track in the queue", usage: "remove last" },
                    { name: "remove user", desc: "Remove all tracks requested by a user", usage: "remove user [user]" },
                    { name: "remove range", desc: "Remove a range of tracks from the queue", usage: "remove range <first> <last>" },
                    { name: "remove absent", desc: "Remove all tracks requested by absent users", usage: "remove absent" },
                    { name: "remove current", desc: "Remove the currently playing track from the queue", usage: "remove current" },
                    { name: "remove keyword", desc: "Remove all the tracks containing the specified keyword", usage: "remove keyword <word>" },
                    { name: "remove duplicates", desc: "Remove all duplicate tracks from the queue", usage: "remove duplicates" },
                ] },
        ],
    },
    {
        page: 6,
        title: "Information",
        description: "Information related commands",
        sections: [
            { name: "Genius", commands: [
                    { name: "lyrics", desc: "Get the lyrics of a song", usage: "lyrics <song>" },
                    { name: "song info", desc: "Get information about a song", usage: "song info [song]" },
                    { name: "top songs", desc: "Get the top songs", usage: "top songs" },
                    { name: "album info", desc: "Get information about an album", usage: "album info <album>" },
                    { name: "artist info", desc: "Get information about an artist", usage: "artist info <artist>" },
                    { name: "searchlyrics", desc: "Search for a song by its lyrics", usage: "searchlyrics <lyrics>" },
                ] },
            { name: "Other", commands: [
                    { name: "save", desc: "Save a song to our private messages", usage: "save" },
                    { name: "queue", desc: "Get a list of the full queue", usage: "queue [page]" },
                    { name: "next up", desc: "Get information about the next track", usage: "next up" },
                    { name: "upcoming", desc: "Get a list of all the upcoming tracks", usage: "upcoming" },
                    { name: "requested", desc: "Get all the tracks requested by a user", usage: "requested [user]" },
                    { name: "now playing", desc: "Get information about the currently playing track", usage: "nowplaying", aliases: ["nowplaying", "np"] },
                    { name: "recently played", desc: "View your recently listened to tracks", usage: "recently played" },
                    { name: "queue information", desc: "Get information about the queue", usage: "queue information" },
                    { name: "session statistics", desc: "Get statistics for the current session", usage: "session statistics" },
                    { name: "session information", desc: "Get information about the current session", usage: "session information", aliases: ["sessioninfo"] },
                ] },
        ],
    },
    {
        page: 7,
        title: "Profile",
        description: "Commands related to your profile",
        sections: [
            { name: "Commands", commands: [
                    { name: "profile", desc: "View your profile", usage: "profile [user]" },
                    { name: "profile set color", desc: "Set your profile background color using a color name", usage: "profile set color <color name>" },
                    { name: "profile set stats color", desc: "Change the server, friend, and track text color on your profile", usage: "profile set stats color <color name | default>" },
                    { name: "profile set privacy", desc: "Set what parts (servers, friends and tracks) are visible on your profile", usage: "profile set privacy <part> <show | hide>" },
                    { name: "profile set background", desc: "Set your profile background", usage: "profile set background <background>" },
                    { name: "profile set visibility", desc: "Set who can view your profile, `public` or `private`", usage: "profile set visibility <public | private>" },
                    { name: "profile set avatar shape", desc: "Set your profile avatar shape, `circle` or `square`", usage: "profile set avatar shape <circle | square>" },
                    { name: "profile set avatar border", desc: "Set your profile avatar border using a color name", usage: "profile set avatar border <color name | none | default>" },
                    { name: "profile set server visibility", desc: "Set who can view profile data from this server, `public` or `private`", usage: "profile set server visibility <public | private>" },
                    { name: "profile set avatar background", desc: "Set your profile avatar background using a color name", usage: "profile set avatar background <color name | default>" },
                ] },
        ],
    },
    {
        page: 8,
        title: "Collection",
        description: "Commands used to store a collection of tracks",
        sections: [
                {
                    name: "Share",
                    commands: [
                        {
                            name: "collection copy",
                            desc: "Create a copy of a collection from a share code",
                            usage: "collection copy share code name",
                            aliases: ["collectioncopy", "playlist copy", "playlistcopy"],
                        },
                        {
                            name: "collection view",
                            desc: "View a collection by a represented share code",
                            usage: "collection view share code",
                            options: ["sort", "reverse"],
                            aliases: ["collectionview", "playlist view", "playlistview"],
                        },
                        {
                            name: "collection share",
                            desc: "Create a share code for a saved collection",
                            usage: "collection share collection name",
                            aliases: ["collectionshare", "playlist share", "playlistshare"],
                        },
                        {
                            name: "collection share codes",
                            desc: "List all the share codes for a saved collection",
                            usage: "collection share codes collection name",
                            aliases: [
                                "collection sharecodes",
                                "collectionsharecodes",
                                "playlist share codes",
                                "playlist sharecodes",
                                "playlistsharecodes",
                            ],
                        },
                        {
                            name: "collection remove share code",
                            desc: "Remove a share code",
                            usage: "collection remove share code collection name | share code",
                            aliases: [
                                "collection remove sharecode",
                                "playlist remove share code",
                                "collectionremovesharecode",
                                "playlist remove sharecode",
                                "playlistremovesharecode",
                            ],
                        },
                    ],
                },
                {
                    name: "Update",
                    commands: [
                        {
                            name: "collection add",
                            desc: "Add multiple tracks to one of your collections",
                            usage: "collection add collection name tracks",
                            options: ["page"],
                            examples: [
                                'collection add "my great collection" 1-5',
                                'collection add "my great collection" https://open.spotify.com/track/2JzZzZUQj3Qff7wapcbKjc',
                                "collection add collection 1 6-8",
                                "collection add collection 5",
                            ],
                            aliases: ["collectionadd", "playlist add", "playlistadd"],
                        },
                        {
                            name: "collection rename",
                            desc: "Rename a saved collection",
                            usage: "collection rename collection name",
                            examples: ["collection rename my great collection"],
                            aliases: ["collectionrename", "playlist rename", "playlistrename"],
                        },
                        {
                            name: "collection remove",
                            desc: "Remove tracks from one of your saved collections",
                            usage: "collection remove collection name tracks",
                            options: ["all", "author"],
                            examples: [
                                'collection remove "my great collection"',
                                "collection remove collection see you again",
                                "collection remove collection 1-50 6",
                                "collection remove collection ed sheeran --all",
                                "collection remove collection ed sheeran --author --all",
                            ],
                            aliases: ["collectionremove", "playlist remove", "playlistremove"],
                        },
                        {
                            name: "collection add unique",
                            desc: "Add all the tracks which are not already in the collection",
                            usage: "collection add unique collection name",
                            examples: ["collection add unique my great collection"],
                            aliases: [
                                "collectionadd unique",
                                "playlist add unique",
                                "playlistadd unique",
                            ],
                        },
                        {
                            name: "collection add current",
                            desc: "Add the current track to one of your collections",
                            usage: "collection add current collection name",
                            examples: ["collection add current my great collection"],
                            aliases: [
                                "collectionaddcurrent",
                                "playlist add current",
                                "playlistaddcurrent",
                            ],
                        },
                    ],
                },
                {
                    name: "Other",
                    commands: [
                        {
                            name: "collections",
                            desc: "Shows all your saved collections and their content",
                            usage: "collections collection name",
                            options: ["sort", "reverse"],
                            aliases: ["collection list", "playlist list", "playlists"],
                        },
                        {
                            name: "collection save",
                            desc: "Save the current queue",
                            usage: "collection save collection name",
                            examples: ["collection save my great collection"],
                            aliases: ["collectionsave", "playlist save", "playlistsave"],
                        },
                        {
                            name: "collection load",
                            desc: "Queue and play an exisiting collection",
                            usage: "collection load collection name | share code",
                            options: ["sort", "shuffle", "insert", "now", "remove", "reverse", "single", "select"],
                            examples: [
                                "collection load",
                                "collection load my great collection",
                                "collection load my great collection --shuffle",
                            ],
                            aliases: [
                                "collection play",
                                "collectionload",
                                "collectionplay",
                                "playlist load",
                                "playlistload",
                            ],
                        },
                        {
                            name: "collection clone",
                            desc: "Clone one of your collections",
                            usage: "collection clone collection name",
                            examples: ["collection clone my great collection"],
                            aliases: ["collectionclone", "playlist clone", "playlistclone"],
                        },
                        {
                            name: "collection merge",
                            desc: "Merge two of your collections together",
                            usage: "collection merge collection",
                            examples: ["collection merge my great collection"],
                            aliases: ["collectionmerge", "playlist merge", "playlistmerge"],
                        },
                        {
                            name: "collection delete",
                            desc: "Delete a saved collection",
                            usage: "collection delete collection name",
                            examples: ["collection delete my great collection"],
                            aliases: ["collectiondelete", "playlist delete", "playlistdelete"],
                        },
                        {
                            name: "collection import",
                            desc: "Import your Groovy playlist from a CSV file",
                            usage: "collection import url | attachment",
                            marker: "⭐",
                        },
                        {
                            name: "collection create",
                            desc: "Create an empty collection",
                            usage: "collection create collection name",
                            examples: ["collection create my great collection"],
                            aliases: ["collectioncreate", "playlist create", "playlistcreate"],
                        },
                    ],
                },
        ],
    },
    {
        page: 9,
        title: "Game",
        description: "Have some fun with your friends, play some games!",
        sections: [
            {
                name: "Guess the song",
                commands: [
                    { name: "games", desc: "See all your guess the song games", usage: "games", options: ["id"] },
                    { name: "guess the song", desc: "Play a guess the song game with your friends", usage: ["guess the song", "guess the song <genre or playlist>"], options: ["exclude", "rounds", "victory-score", "seeded", "title", "artist", "featured-artists", "round-delay", "round-length", "match-percentage", "channel", "list-genres"], aliases: ["gts"] },
                    { name: "leaderboard games", desc: "Shows the leaderboard for guess the song games", usage: "leaderboard games", options: ["server"], aliases: ["lb games"] },
                ],
            },
        ],
    },
    {
        page: 10,
        title: "Settings",
        description: "Commands used for configuring sessions",
        sections: [
            {
                name: "Track",
                commands: [
                    { name: "set max track length", desc: "Set the max track length", usage: "set max track length <length>", examples: ["set max track length 1m 10s", "set max track length 00:30", "set max track length default"] },
                    { name: "set min track length", desc: "Set the min track length", usage: "set min track length <length>", examples: ["set min track length 1m 10s", "set min track length 00:30", "set min track length default"] },
                ],
            },
            {
                name: "Vote Skip",
                commands: [
                    { name: "set vote skip", desc: "Set whether or not vote skipping is enabled", usage: "set vote skip <enabled>", examples: ["set vote skip enable", "set vote skip disable", "set vote skip default"] },
                    { name: "set vote skip percentage", desc: "Set the required percentage to vote skip a track", usage: "set vote skip percentage <percentage>", examples: ["set vote skip percentage 50%", "set vote skip percentage 0.51", "set vote skip percentage default"] },
                ],
            },
            {
                name: "Playlist",
                commands: [
                    { name: "set max playlist length", desc: "Set the max length allowed for a single playlist", usage: "set max playlist length <length>", examples: ["set max playlist length 30:00", "set max playlist length 30m 30s", "set max playlist length default"] },
                    { name: "set max playlist tracks", desc: "Set the max tracks allowed for a single playlist", usage: "set max playlist tracks <amount>", examples: ["set max playlist tracks 30", "set max playlist tracks default"] },
                ],
            },
            {
                name: "User",
                commands: [
                    { name: "set max user tracks", desc: "Set the max queued tracks for a single user", usage: "set max user tracks <amount>", examples: ["set max user tracks 30", "set max user tracks default"] },
                    { name: "set max user tracks length", desc: "Set the max queued length for a single user", usage: "set max user tracks length <length>", examples: ["set max user tracks length 30:00", "set max user tracks length 30m 30s", "set max user tracks length default"] },
                ],
            },
            {
                name: "Default",
                commands: [
                    { name: "set default volume", desc: "Set the default volume", usage: "set default volume <volume>", examples: ["set default volume 150", "set default volume default"] },
                    { name: "set default autoplay", desc: "Set the default autoplay value", usage: "set default autoplay <enabled>", examples: ["set default autoplay enable", "set default autoplay disable", "set default autoplay default"] },
                    { name: "set default repeat queue", desc: "Set the default repeat queue value", usage: "set default repeat queue <enabled>", examples: ["set default repeat queue enable", "set default repeat queue disable", "set default repeat queue default"] },
                    { name: "set default select random", desc: "Set the default select random value", usage: "set default select random <enabled>", examples: ["set default select random enable", "set default select random disable", "set default select random default"] },
                    { name: "set default shuffle repeat", desc: "Set the default shuffle repeat value", usage: "set default shuffle repeat <enabled>", examples: ["set default shuffle repeat enable", "set default shuffle repeat disable", "set default shuffle repeat default"] },
                    { name: "set default remove after played", desc: "Set the default remove after played value", usage: "set default remove after played <enabled>", examples: ["set default remove after played enable", "set default remove after played disable", "set default remove after played default"] },
                ],
            },
            {
                name: "Search",
                commands: [
                    { name: "set search type", desc: "Set the default track search type", usage: "set search type <search type>", examples: ["set search type spotify", "set search type soundcloud", "set search type default"] },
                ],
            },
            {
                name: "Blacklist",
                commands: [
                    { name: "blacklist title", desc: "Blacklist all tracks by the title", usage: "blacklist title <title>", examples: ["blacklist title earrape", "blacklist title ear rape"] },
                    { name: "blacklist author", desc: "Blacklist all tracks by the author's name", usage: "blacklist author <author>", examples: ["blacklist author wiz khalifa"] },
                    { name: "unblacklist title", desc: "Remove a title blacklist", usage: "unblacklist title <title>", examples: ["unblacklist title see you again"] },
                    { name: "unblacklist author", desc: "Remove an author blacklist", usage: "unblacklist author <author>", examples: ["unblacklist author wiz khalifa"] },
                    { name: "blacklisted titles", desc: "View all blacklisted titles", usage: "blacklisted titles", aliases: ["blacklisted title"] },
                    { name: "blacklisted authors", desc: "View all blacklisted authors", usage: "blacklisted authors", aliases: ["blacklisted author"] },
                ],
            },
            {
                name: "Other",
                commands: [
                    { name: "settings", desc: "View all session settings", usage: "settings", options: ["server", "self", "session"], aliases: ["settings reset"] },
                    { name: "settings reset", desc: "Reset all the settings", usage: "settings reset", options: ["server", "self", "session"], aliases: ["properties reset", "reset properties", "propertiesreset", "resetproperties", "reset settings", "settingsreset", "resetsettings"] },
                ],
            },
        ],
    },
    {
        page: 11,
        title: "Settings Announce",
        description: "Configure how the bot notifies users about things happening in the session, for instance, when a track starts playing",
        sections: [
            {
                name: "Text",
                commands: [
                    settingHelp(
                        "set text announce",
                        "Set whether or not the bot should announce when tracks start playing",
                        "set text announce <enabled>",
                        ["set text announce enable", "set text announce disable", "set text announce default"],
                        ["toggle text announce", "text announce toggle", "toggle textannounce", "textannounce toggle", "text announce set", "set textannounce", "textannounce set"]
                    ),
                    settingHelp(
                        "set text announce extended",
                        "Set whether or not text announcements should show more information in the playing message, such as the requester, thumbnail, length and position in the queue",
                        "set text announce extended <enabled>",
                        ["set text announce extended enable", "set text announce extended disable", "set text announce extended default"],
                        ["toggle text announce extended", "text announce extended toggle", "toggle textannounceextended", "textannounceextended toggle", "text announce extended set", "set textannounceextended", "textannounceextended set"]
                    ),
                    settingHelp(
                        "set text announce auto delete",
                        "Set whether or not text announcements should be deleted once they are no longer relevant, this means it will only keep the most recent announcement message",
                        "set text announce auto delete <enabled>",
                        ["set text announce auto delete enable", "set text announce auto delete disable", "set text announce auto delete default"],
                        ["toggle text announce auto delete", "text announce auto delete toggle", "text announce auto delete set", "toggle textannounceautodelete", "textannounceautodelete toggle", "set textannounceautodelete", "textannounceautodelete set"]
                    ),
                ],
            },
            {
                name: "Stage",
                commands: [
                    settingHelp(
                        "set stage announce",
                        "Update the stage channel topic to the currently playing track",
                        "set stage announce <enabled>",
                        ["set stage announce enable", "set stage announce disable", "set stage announce default"],
                        ["toggle stage announce", "stage announce toggle", "toggle stageannounce", "stageannounce toggle", "stageannounce set", "set stageannounce", "stage announce set"],
                        undefined,
                        "Set whether or not the bot should update the stage channel topic to the title of the currently playing track"
                    ),
                    settingHelp(
                        "set stage announce template",
                        "Set the stage channel topic template",
                        "set stage announce template <template>",
                        ["set stage announce template ${track.title}", "set stage announce template [${track.duration}] ${track.title}", "set stage announce template 24/7 Music - [${track.title}]"],
                        ["stage announce template set", "set stageannouncetemplate", "stageannouncetemplate set"],
                        [
                            "**Track** - The track that started playing",
                            "`\${track.title}` - The title of the track",
                            "`\${track.author}` - The author of the track",
                            "`\${track.duration}` - The duration of the track (03:49)",
                            "`\${track.source.name}` - The source of the track (spotify, soundcloud etc)",
                            "`\${track.identifier}` - The unique identifier of the track",
                            "",
                            "**Requester** - The user that requested the track",
                            "`\${requester.name}` - The name of the user",
                            "`\${requester.tag}` - The tag of the user",
                            "`\${requester.id}` - The id of the user",
                        ].join("\n"),
                        "Set the stage channel topic template, the template will be used to determine what the topic will be set as."
                    ),
                ],
            },
            {
                name: "Voice Status",
                commands: [
                    settingHelp(
                        "set voice status announce",
                        "Update the voice channel status to the currently playing track",
                        "set voice status announce <enabled>",
                        ["set voice status announce enable", "set voice status announce disable", "set voice status announce default"],
                        ["voice status", "toggle voice status announce", "voice status announce toggle", "toggle voicestatusannounce", "voicestatusannounce toggle", "voice status announce set", "set voicestatusannounce", "voicestatusannounce set"],
                        undefined,
                        "Set whether or not the bot should update the voice channel status to the title of the currently playing track"
                    ),
                    settingHelp(
                        "set voice status announce template",
                        "Set the voice channel status template",
                        "set voice status announce template <template>",
                        ["set voice status announce template Playing: ${track.title} by ${track.author}", "set voice status announce template [${track.duration}] ${track.title}", "set voice status announce template 24/7 Music - [${track.title}]"],
                        ["voice status announce template set", "set voicestatusannouncetemplate", "voicestatusannouncetemplate set"],
                        [
                            "**Track** - The track that started playing",
                            "`\${track.title}` - The title of the track",
                            "`\${track.author}` - The author of the track",
                            "`\${track.duration}` - The duration of the track (03:49)",
                            "`\${track.source.name}` - The source of the track (spotify, soundcloud etc)",
                            "`\${track.source.icon.emoji}` - An emoji icon for the source of the track (if available)",
                            "`\${track.identifier}` - The unique identifier of the track",
                            "",
                            "**Requester** - The user that requested the track",
                            "`\${requester.name}` - The name of the user",
                            "`\${requester.tag}` - The tag of the user",
                            "`\${requester.id}` - The id of the user",
                        ].join("\n"),
                        "Set the voice channel status template, the template will be used to determine what the status will be set to."
                    ),
                    settingHelp(
                        "set voice status announce default status",
                        "Set the default voice status for when nothing is playing, set this to `default` to make it remove the status",
                        "set voice status announce default status <status>",
                        ["set voice status announce default status Nothing is playing", "set voice status announce default status default"],
                        ["voice status announce default status set", "set voicestatusannouncedefaultstatus", "voicestatusannouncedefaultstatus set"]
                    ),
                ],
            },
            {
                name: "Voice",
                commands: [
                    settingHelp(
                        "set voice announce",
                        "Set whether or not the bot should announce actions in the voice channel, currently it will only announce when there are no more tracks",
                        "set voice announce <enabled>",
                        ["set voice announce enable", "set voice announce disable", "set voice announce default"],
                        ["toggle voice announce", "voice announce toggle", "toggle voiceannounce", "voiceannounce toggle", "voice announce set", "set voiceannounce", "voiceannounce set"]
                    ),
                ],
            },
        ],
    },
    {
        page: 12,
        title: "Permissions",
        description: "Commands used to view and configure music permissions. Only the active session owner or DJ can change rules, regardless of server admin status.",
        sections: [
            {
                name: "Commands",
                commands: [
                    permissionHelp(
                        "permissions",
                        "Get the configured permissions of the current session or user. Viewing works outside a voice channel; permission changes require the active session owner or DJ to be in the active voice channel. If you are in a session, no option was provided and the guild is using combine as the permission mode this will return the effective permissions of the current session meaning both the user and server's permissions combined together",
                        "permissions <role | user | everyone> [--session|--server|--self]",
                        ["permissions @Joakim", "permissions everyone", "permissions --server", "permissions --self"],
                        ["perms"]
                    ),
                    permissionHelp(
                        "permission deny",
                        "Deny a specific permission for the current session",
                        "permission deny <role | user | everyone> <permission> [--session|--server|--self]",
                        ["permission deny everyone add track", "permission deny @Joakim remove track"],
                        [
                            "permissions remove", "permission remove", "remove permission", "permissions deny",
                            "denypermission", "permissiondeny", "deny permission", "permissionsdeny",
                        ],
                        true
                    ),
                    permissionHelp(
                        "permission allow",
                        "Allow a specific permission for the current session",
                        "permission allow <role | user | everyone> <permission> [--session|--server|--self]",
                        ["permission allow everyone add track", "permission allow @Joakim remove track"],
                        [
                            "permissions allow", "permissionsallow", "allow permission", "permissions add",
                            "permission add", "add permission", "permissionallow", "allowpermission",
                            "permissionsadd", "permissionadd",
                        ],
                        true
                    ),
                    permissionHelp(
                        "permissions reset",
                        "Reset the permissions of a session or user",
                        "permissions reset <role | user | everyone | all> [--session|--server|--self]",
                        ["permissions reset @Joakim", "permissions reset everyone"],
                        [
                            "reset permissions", "permissionsreset", "permission reset",
                            "permissionreset", "resetpermissions",
                        ]
                    ),
                    permissionHelp(
                        "permissions deny all",
                        "Deny all permission for the current session",
                        "permissions deny all <role | user | everyone> [--session|--server|--self]",
                        ["permissions deny all everyone", "permissions deny all @Joakim"],
                        [
                            "permissions remove all", "remove all permissions", "permission remove all",
                            "deny all permissions", "permissiondenyall", "denyallpermissions",
                            "permissionremoveall", "permission deny all",
                        ]
                    ),
                    permissionHelp(
                        "permissions allow all",
                        "Allow all permissions",
                        "permissions allow all <role | user | everyone> [--session|--server|--self]",
                        ["permissions allow all everyone", "permissions allow all @Joakim"],
                        [
                            "allow all permissions", "permission allow all", "permissionsallowall",
                            "allowallpermissions", "permissionallowall", "add all permissions",
                            "permissions add all", "permission add all",
                        ]
                    ),
                ],
            },
        ],
    },
    {
        page: 13,
        title: "Owner",
        description: "Commands related to the session owner",
        sections: [
            {
                name: "Commands",
                commands: [
                    { name: "rebind", desc: "Update announcement channel", usage: "rebind <text channel>", examples: ["rebind #bot-commands"] },
                    { name: "claim ownership", desc: "Claim ownership of the current session", usage: "claim ownership", aliases: ["claimownership", "co"] },
                    { name: "transfer ownership", desc: "Transfer the session ownership to another member", usage: "transfer ownership <user>", examples: ["transfer ownership @Joakim"], aliases: ["transferownership", "to"] },
                ],
            },
        ],
    },
    {
        page: 14,
        title: "Prefix",
        description: "Prefix related commands",
        sections: [
            {
                name: "Server",
                commands: [
                    { name: "prefix server add", desc: "Add additional prefixes for this server", usage: "prefix server add <prefix>" },
                    { name: "prefix server set", desc: "Set a custom prefix for this server", usage: "prefix server set <prefix>" },
                    { name: "prefix server reset", desc: "Remove all custom prefixes from the server", usage: "prefix server reset" },
                    { name: "prefix server remove", desc: "Remove a custom prefix from the server", usage: "prefix server remove <prefix>" },
                ],
            },
            {
                name: "Self",
                commands: [
                    { name: "prefix self add", desc: "Add additional prefixes", usage: "prefix self add <prefix>" },
                    { name: "prefix self set", desc: "Set a custom prefix", usage: "prefix self set <prefix>" },
                    { name: "prefix self reset", desc: "Remove all custom prefixes", usage: "prefix self reset" },
                    { name: "prefix self remove", desc: "Remove a custom prefix", usage: "prefix self remove <prefix>" },
                    { name: "prefix self combine", desc: "Combine your prefixes with the server's", usage: "prefix self combine" },
                ],
            },
            {
                name: "Other",
                commands: [
                    { name: "prefix list", desc: "Get all available prefixes", usage: "prefix list" },
                ],
            },
        ],
    },
    {
        page: 15,
        title: "Server",
        description: "Server related commands",
        sections: [
            {
                name: "Session",
                commands: [
                    { name: "session mode", desc: "See the current session mode settings", usage: "session mode" },
                    { name: "session mode set", desc: "Set the session control mode for all sessions in the server", usage: "session mode set <mode>" },
                    {
                        name: "permission mode set",
                        desc: "Set the permission mode for all sessions",
                        detailDescription: "Set how permissions are evaluated across sessions. Available modes are `user`, `server`, and `combine`. Only server admins can change this setting, and session mode must be `server` first.",
                        usage: "permission mode set <mode>",
                        examples: [
                            "permission mode set user",
                            "permission mode set server",
                            "permission mode set combine",
                        ],
                        aliases: [
                            "permissions mode set",
                            "set permission mode",
                            "set permissions mode",
                        ],
                    },
                    { name: "properties mode set", desc: "Set the properties mode for all sessions", usage: "properties mode set <mode>" },
                    { name: "properties combine mode set", desc: "Set the properties combine mode for all sessions", usage: "properties combine mode set <mode>" },
                ],
            },
            {
                name: "Command availability",
                commands: [
                    { name: "command enable", desc: "Enable a disabled command for this server", usage: "command enable <command>" },
                    { name: "command toggle", desc: "Toggle enable/disable a command", usage: "command toggle <command>" },
                    { name: "command disable", desc: "Disable a command for this server", usage: "command disable <command>" },
                    { name: "disabled commands", desc: "Get all disabled commands for this server", usage: "disabled commands" },
                    { name: "command enable all", desc: "Enable all disabled commands for this server", usage: "command enable all" },
                    { name: "command disable all", desc: "Disable all commands for this server", usage: "command disable all" },
                ],
            },
            {
                name: "Other",
                commands: [
                    { name: "24/7", desc: "24/7 mode, the bot will not leave the channel by itself ⭐", usage: "24/7" },
                    { name: "lock", desc: "Lock the session, locking a session disables the permissions", usage: "lock" },
                    { name: "timeouts", desc: "View all session timeout durations", usage: "timeouts" },
                    { name: "timeout set", desc: "Set the timeout time for sessions", usage: "timeout set <type> <time>", examples: ["timeout set playing 5m", "timeout set listeners 03:00", "timeout set pause default", "timeout set listeners infinite"], aliases: ["set timeout"] },
                    { name: "auto delete toggle", desc: "Auto deletes the message which triggered a command", usage: "auto delete toggle" },
                    { name: "page delete toggle", desc: "Auto deletes paged messages when they timeout", usage: "page delete toggle" },
                    { name: "multi bot ownership", desc: "Allows a single user to own multiple sessions", usage: "multi bot ownership" },
                    { name: "announce channel set", desc: "Set the announce channel for all sessions", usage: "announce channel set <channel>" },
                    { name: "preferred bots server", desc: "Set the preferred order you want the bots to join in", usage: "preferred bots server <bots>", examples: ["preferred bots server @Jockie Music (1)", "preferred bots server @Jockie Music (1) @Jockie Music (2)", "preferred bots server reset"] },
                    { name: "announce channel reset", desc: "Remove the currently set announce channel", usage: "announce channel reset" },
                    { name: "page replace delete toggle", desc: "Auto deletes paged messages when they are replaced", usage: "page replace delete toggle" },
                    { name: "dashboard statistics access", desc: "Set who can view dashboard statistics for this server, everyone or none", usage: "dashboard statistics access <access>", examples: ["dashboard statistics access everyone", "dashboard statistics access none", "dashboard statistics access default"], aliases: ["dashboard set statistics access", "set dashboard statistics access", "dashboard statistics access set"] },
                ],
            },
        ],
    },
];

const REFERENCE_COMMAND_DETAILS = {
    "autoplay toggle": {
        desc: "Toggle autoplay",
        aliases: ["auto play toggle", "autoplaytoggle", "autoplay"],
    },
    play: {
        desc: "Queue a track or playlist from a search term or url",
        detailDescription:
            "Spotify playlists are queued in chunks of up to 100 tracks. Use `--page` to choose another chunk.",
        usage: "play search term | url",
        options: ["sort", "start", "end", "page", "shuffle", "reverse", "insert", "now", "search", "remove", "single", "select", "search-type"],
        examples: [
            "play see you again",
            "play see you again --insert",
            "play https://open.spotify.com/track/2JzZzZUQj3Qff7wapcbKjc",
            "play https://open.spotify.com/playlist/<id> --page 2",
            "play https://music.apple.com/us/playlist/buzzworthy/pl.b879b0aae78e4752bcc82247977a9f3d",
        ],
        aliases: ["p"],
    },
    playrecent: {
        desc: "Queue your recently played tracks",
        options: ["sort", "start", "end", "all", "shuffle", "reverse", "insert", "now", "remove", "single", "select"],
        examples: [
            "playrecent",
            "playrecent --all",
            "playrecent --all --now --insert",
        ],
        aliases: ["pr"],
    },
    radio: {
        desc: "Search and play from a radio station",
        usage: "radio station name",
        options: ["location", "country", "random"],
        examples: [
            "radio nrj",
            "radio nrj --location=stockholm",
            "radio nrj --country",
            "radio --location=stockholm",
            "radio --country=sweden",
            'radio --country="united states" --random',
        ],
    },
    resumesession: {
        name: "resume session",
        desc: "Resume a previous session",
        options: ["view"],
        aliases: ["resumesession"],
    },
    join: {
        desc: "Makes me join your voice channel",
        aliases: ["come here", "summon"],
    },
    leave: {
        desc: "Makes me leave the voice channel",
        usage: "leave leave time",
        examples: ["leave", "leave 1h", "leave cancel"],
        aliases: ["disconnect", "fuck off", "fuckoff", "stop", "dc"],
    },
    albumsearch: {
        name: "album search",
        desc: "Search and queue an album",
        usage: "album search search term",
        options: ["sort", "shuffle", "reverse", "insert", "now", "remove", "single", "select"],
        examples: ["album search the stranger billy joel"],
        aliases: ["albumsearch", "album play", "playalbum", "albumplay", "album"],
    },
    playlistsearch: {
        name: "playlist search",
        desc: "Search and queue a playlist",
        usage: "playlist search search term",
        options: ["sort", "shuffle", "reverse", "insert", "now", "remove", "single", "select"],
        examples: ["playlist search top tracks sweden"],
        aliases: ["playlistsearch", "playlist play", "playplaylist", "playlistplay", "playlist", "pls", "pp"],
    },
    search: {
        desc: "Search for a track to play",
        usage: "search search term",
        options: ["start", "end", "insert", "now", "remove", "all", "search-type"],
        examples: [
            "search see you again",
            "search see you again --insert --soundcloud",
        ],
    },
    insert: {
        desc: "Insert a track right after the one that is currently playing",
        usage: "insert search term | url",
        options: ["sort", "start", "end", "page", "shuffle", "reverse", "now", "search", "remove", "single", "select", "search-type"],
        examples: [
            "insert see you again",
            "insert see you again --soundcloud --now",
            "insert https://open.spotify.com/track/2JzZzZUQj3Qff7wapcbKjc",
        ],
    },
    playleave: {
        desc: "Queue a track, after it has finished playing the bot will leave",
        usage: "playleave search term | url",
        options: ["start", "end", "page", "search", "single", "select", "search-type"],
        examples: [
            "playleave see you again",
            "playleave https://open.spotify.com/track/2JzZzZUQj3Qff7wapcbKjc",
        ],
        aliases: ["pl"],
    },
    playlistselect: {
        name: "playselect",
        desc: "Select and queue a single track from a playlist by url",
        usage: "playselect url",
        options: ["sort", "start", "end", "page", "shuffle", "reverse", "insert", "now", "remove"],
        examples: ["playselect https://open.spotify.com/playlist/37i9dQZEVXbNG2KDcFcKOF"],
        aliases: ["select play", "selectplay"],
    },
    playingsingle: {
        name: "playsingle",
        desc: "Queue a single track from a playlist by url",
        usage: "playsingle url",
        options: ["sort", "start", "end", "page", "shuffle", "reverse", "insert", "now", "remove"],
        examples: ["playsingle https://open.spotify.com/playlist/37i9dQZEVXbNG2KDcFcKOF"],
        aliases: ["single play", "singleplay", "ps"],
    },
    backward: {
        desc: "Wind the track backwards",
        usage: "backward time",
        examples: ["backward 30s", "backward 00:30", "backward 1m 30s"],
        aliases: ["backwards", "bw"],
    },
    "end time": {
        desc: "Set the end position of the current track",
        usage: "end time time | reset",
        examples: ["end time 3m", "end time 03:30", "end time 3m 30s"],
        aliases: ["end position", "endposition", "trim end", "endtime", "trimend"],
    },
    forward: {
        desc: "Wind the track forwards",
        usage: "forward time",
        aliases: ["forwards", "fw"],
    },
    pause: {
        desc: "Pause the current session",
        options: ["force"],
    },
    resume: {
        desc: "Resume playing the current track",
        aliases: ["unpause"],
    },
    "start time": {
        desc: "Set the start position of the current track",
        usage: "start time time | reset",
        examples: ["start time 30s", "start time 00:30", "start time 1m 10s"],
        aliases: ["start position", "startposition", "trim start", "starttime", "trimstart"],
    },
    volume: {
        desc: "Change the volume",
        usage: "volume volume",
        examples: ["volume", "volume 0", "volume 100", "volume 200"],
        aliases: ["vol"],
    },
    "wind to": {
        desc: "Wind to the desired position in the track",
        usage: "wind to time",
        examples: ["wind to 30s", "wind to 00:30", "wind to 1m 10s"],
        aliases: ["windto", "seek", "wind"],
    },
    next: {
        desc: "Go to the next track in the queue",
    },
    skip: {
        desc: "Skip the current track",
        aliases: ["s"],
    },
    "skip to": {
        desc: "Skip to the desired track",
        usage: "skip to track index",
        options: ["first"],
        examples: ["skip to 3", "skip to first", "skip to last", "skip to +3", "skip to -3", "skip to last -3"],
        aliases: ["jump to", "skipto", "jumpto", "jump"],
    },
    previous: {
        desc: "Go to the previous track in the queue",
        aliases: ["prev", "back"],
    },
    "vote skip": {
        desc: "Vote to skip the current track, same as skip but forces a vote",
        aliases: ["voteskip"],
    },
    "restart queue": {
        name: "restart",
        desc: "Restart the queue",
        aliases: ["start over", "startover"],
    },
    "repeat queue": {
        desc: "Repeat the queue",
        usage: "repeat queue repeat count",
        examples: ["repeat queue", "repeat queue 5"],
        aliases: ["repeatqueue", "loop queue", "loopqueue", "loop all", "repeat q", "loopall", "repeatq", "loop q", "loopq", "lq", "rq", "la"],
    },
    "repeat current": {
        desc: "Repeat the current track",
        usage: "repeat current repeat count",
        examples: ["repeat current", "repeat current 5"],
        aliases: ["repeatcurrent", "loop current", "loopcurrent", "repeat c", "repeatc", "repeat", "loop c", "loopc", "loop"],
    },
    "repeat disable": {
        desc: "Disable any repeating which is currently enabled",
        aliases: ["repeatdisable", "loop disable", "loopdisable", "repeat off", "repeatoff", "loop off", "loopoff"],
    },
    "rewind": {
        desc: "Rewind the current track",
        aliases: ["seek"],
    },
    "select random": {
        desc: "Select tracks in the queue at random",
        usage: "select random enable",
        examples: ["select random", "select random enable", "select random disable"],
        aliases: ["select randomly", "selectrandomly", "selectrandom"],
    },
    "remove after played": {
        desc: "Remove tracks after they have been played",
        aliases: ["removeafterplayed"],
    },
    "shuffle repeat": {
        desc: "Shuffle the queue every time it repeats",
        aliases: ["shuffle repeat toggle", "shufflerepeat toggle", "shuffle on repeat", "shufflerepeat"],
    },
    sort: {
        desc: "Sort the queue",
        usage: "sort sort type start over",
        options: ["reverse"],
        examples: ["sort length", "sort title false"],
    },
    "mass move": {
        desc: "Move multiple tracks in the queue",
        usage: "mass move from start from end to",
        examples: ["mass move 3 6 1", "mass move first current last", "mass move current current+3 first"],
    },
    move: {
        desc: "Move a track in the queue",
        usage: "move from to",
        examples: ["move 1 30", "move first last", "move current last", "move first+1 first"],
    },
    swap: {
        desc: "Swap the position of two tracks",
        usage: "swap track 1 track 2",
        examples: ["swap 1 2", "swap first last"],
    },
    reverse: {
        desc: "Reverse the current queue",
        usage: "reverse start over",
        examples: ["reverse", "reverse false"],
    },
    shuffle: {
        desc: "Shuffle the queue",
        usage: "shuffle ?",
        options: ["restart", "keep-position", "upcoming"],
        examples: ["shuffle", "shuffle --restart"],
        aliases: ["shuffle queue", "shufflequeue"],
    },
    reorder: {
        desc: "Order the queue by specified option",
        usage: "reorder order option",
        options: ["restart", "upcoming"],
        examples: ["reorder added first", "reorder fair --upcoming"],
        aliases: ["order"],
    },
    clear: {
        desc: "Remove all the tracks from the queue",
        aliases: ["remove all", "removeall", "rm all"],
    },
    "mass remove": {
        desc: "Remove multiple tracks from the queue",
        usage: "mass remove track indexes",
        examples: ["mass remove 1 3 6", "mass remove 1-3 6"],
        aliases: ["massremove", "mass rm", "massrm"],
    },
    remove: {
        desc: "Remove a track from the queue",
        usage: "remove track index",
        examples: ["remove 1", "remove first", "remove current+1"],
        aliases: ["rm"],
    },
    "remove absent": {
        desc: "Remove all tracks requested by an absent users",
        aliases: ["removeabsent", "rm absent", "rmabsent"],
    },
    "remove current": {
        desc: "Remove the currently playing track from the queue",
        aliases: ["removecurrent", "rm current", "rmcurrent", "rm c", "rmc"],
    },
    "remove duplicates": {
        desc: "Remove all duplicate tracks from the queue",
        aliases: ["remove duplicate", "removeduplicates", "removeduplicate", "rm duplicates", "rm duplicate", "rmduplicates", "rmduplicate"],
    },
    "remove keyword": {
        desc: "Remove all the tracks containing the specified keyword",
        usage: "remove keyword keyword",
        examples: ["remove keyword see you again"],
        aliases: ["removekeyword", "rm keyword", "rmkeyword"],
    },
    "remove last": {
        desc: "Remove the last track in the queue",
        aliases: ["removelast", "rm last", "rmlast", "undo"],
    },
    "remove range": {
        desc: "Remove a range of tracks from the queue",
        usage: "remove range start end",
        examples: ["remove range \"see you again\" current-1", "remove range first first+10", "remove range current+1 last"],
        aliases: ["rr"],
    },
    "remove user": {
        desc: "Remove all tracks requested by a user",
        usage: "remove user user",
        examples: ["remove user @Joakim"],
        aliases: ["removeuser", "rm user", "rmuser"],
    },
};

for (const page of HELP_PAGES) {
    for (const section of page.sections) {
        for (const command of section.commands) {
            const details = REFERENCE_COMMAND_DETAILS[command.name];
            if (details) {
                Object.assign(command, details, { detailFormat: "command" });
            }
        }
    }
}

const TOTAL_PAGES = HELP_PAGES.length;

const PERMISSION_HELP_SEARCH_ENTRIES = [
    {
        name: "permissions",
        description: "Get the permissions of the current session or a user",
    },
    {
        name: "permission deny",
        description: "Deny a specific permission for the current session",
    },
    {
        name: "permission allow",
        description: "Allow a specific permission for the current session",
    },
    {
        name: "permissions reset",
        description: "Reset the permissions of a session or user",
    },
    {
        name: "permission mode set",
        description: "Set the permission mode for all sessions",
    },
    {
        name: "permissions deny all",
        description: "Deny all permission for the current session",
    },
    {
        name: "permissions allow all",
        description: "Allow all permissions",
    },
];

// Session storage for interactive help navigation (messageId -> state)
const helpSessions = new Map();
const HELP_SESSION_TIMEOUT_MS = 15 * 60 * 1000;

function saveHelpSession(message, state, guildId) {
    if (!message?.id) return;
    const previous = helpSessions.get(message.id);
    if (previous?.timer) clearTimeout(previous.timer);
    const session = { ...state };
    const deleteOnTimeout = getServerSettings(getGuildData(guildId)).pageDeleteOnTimeout;
    session.timer = setTimeout(async () => {
        helpSessions.delete(message.id);
        if (!deleteOnTimeout) return;
        try {
            await message.delete();
        } catch (error) {
            if (error.code !== 10008) {
                console.warn(
                    `[euphire] Could not delete expired help message ${message.id}:`,
                    error.message
                );
            }
        }
    }, HELP_SESSION_TIMEOUT_MS);
    session.timer.unref?.();
    helpSessions.set(message.id, session);
}

async function updateHelpMessage(interaction, session, payload) {
    const guildId = interaction.guild?.id;
    const deleteOnReplace = getServerSettings(
        getGuildData(guildId)
    ).pageDeleteOnReplace;
    if (deleteOnReplace) {
        await interaction.deferUpdate();
        await interaction.message.delete();
        const previousSession = helpSessions.get(interaction.message.id);
        if (previousSession?.timer) clearTimeout(previousSession.timer);
        helpSessions.delete(interaction.message.id);
        const replacement = await interaction.channel.send(payload);
        saveHelpSession(replacement, session, guildId);
        return replacement;
    }

    const updated = await interaction.update(payload);
    saveHelpSession(interaction.message, session, guildId);
    return updated;
}

/**
 * Build the embed for a specific help page matching the exact reference UI
 */
function buildPageEmbed(pageNumber) {
    const pageIndex = Math.max(0, Math.min(pageNumber - 1, TOTAL_PAGES - 1));
    const data = HELP_PAGES[pageIndex];

    let content = `Page **${data.page}/${TOTAL_PAGES}**\n\n`;
    content += `[${data.title}](https://discord.gg/mCCyM8Msxm)\n`;
    content += "----------------------------------------\n";
    content += `${data.description}\n`;
    content += "----------------------------------------\n\n";

    for (const section of data.sections) {
        content += `${section.name}\n`;
        for (const cmd of section.commands) {
            content += `**${cmd.name}**: *${cmd.desc}*${cmd.marker ? ` ${cmd.marker}` : ""}\n`;
        }
        content += "\n";
    }

    content += "-# next page | previous page | go to page <page> | cancel";

    return new EmbedBuilder()
        .setColor(0x2b2d31)
        .setDescription(content.trim());
}

/**
 * Build the select menu and pagination buttons for a page
 */
function buildPageComponents(pageNumber) {
    const pageIndex = Math.max(0, Math.min(pageNumber - 1, TOTAL_PAGES - 1));
    const data = HELP_PAGES[pageIndex];

    // Collect all commands on this page for the dropdown
    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("help_command_select")
        .setPlaceholder("Select a command for more information")
        .setMinValues(1)
        .setMaxValues(1);

    const seenNames = new Set();
    for (const section of data.sections) {
        for (const cmd of section.commands) {
            if (seenNames.has(cmd.name)) continue;
            seenNames.add(cmd.name);

            selectMenu.addOptions(
                new StringSelectMenuOptionBuilder()
                    .setLabel(cmd.name.slice(0, 100))
                    .setDescription(cmd.desc.slice(0, 100))
                    .setValue(cmd.name)
            );
        }
    }

    const selectRow = new ActionRowBuilder().addComponents(selectMenu);

    // Navigation buttons row: <<  <  >  >>
    const isFirstPage = pageNumber <= 1;
    const isLastPage = pageNumber >= TOTAL_PAGES;

    const btnFirst = new ButtonBuilder()
        .setCustomId("help_nav_first")
        .setLabel("<<")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(isFirstPage);

    const btnPrev = new ButtonBuilder()
        .setCustomId("help_nav_prev")
        .setLabel("<")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(isFirstPage);

    const btnNext = new ButtonBuilder()
        .setCustomId("help_nav_next")
        .setLabel(">")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(isLastPage);

    const btnLast = new ButtonBuilder()
        .setCustomId("help_nav_last")
        .setLabel(">>")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(isLastPage);

    const navRow = new ActionRowBuilder().addComponents(btnFirst, btnPrev, btnNext, btnLast);

    return [selectRow, navRow];
}

function buildPermissionHelpSearchEmbed() {
    const commandList = PERMISSION_HELP_SEARCH_ENTRIES.map(
        ({ name, description }, index) =>
            `${index + 1}. **${name}:** *${description}*`
    ).join("\n");
    return new EmbedBuilder()
        .setColor(0x2b2d31)
        .setDescription(`Page **1/1**\n\n${commandList}\n\n-# cancel`);
}

function buildPermissionHelpSearchComponents() {
    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId("help_permission_search_select")
        .setPlaceholder("Make a selection")
        .setMinValues(1)
        .setMaxValues(1);

    PERMISSION_HELP_SEARCH_ENTRIES.forEach(({ name, description }, index) => {
        const numberEmoji = `${index + 1}\uFE0F\u20E3`;
        selectMenu.addOptions(
            new StringSelectMenuOptionBuilder()
                .setLabel(`${name}: ${description}`.slice(0, 100))
                .setValue(String(index + 1))
                .setEmoji(numberEmoji)
        );
    });

    return [new ActionRowBuilder().addComponents(selectMenu)];
}

/**
 * Build detailed command information embed matching the new UI design
 */
function formatAliasesBlock(aliases) {
    const midpoint = Math.ceil(aliases.length / 2);
    const leftColumn = aliases.slice(0, midpoint);
    const rightColumn = aliases.slice(midpoint);
    const leftWidth = Math.max(...leftColumn.map((alias) => alias.length));
    const useColumns =
        rightColumn.length > 0 &&
        leftWidth + 4 + Math.max(...rightColumn.map((alias) => alias.length)) <= 52;
    const lines = useColumns
        ? leftColumn.map(
              (alias, index) =>
                  `${alias.padEnd(leftWidth + 4)}${rightColumn[index] || ""}`
          )
        : aliases;
    return `\`\`\`\n${lines.join("\n")}\n\`\`\``;
}

function buildCommandDetailEmbed(commandName, prefix = "e!") {
    let foundCmd = null;
    let foundCategory = null;

    for (const page of HELP_PAGES) {
        for (const section of page.sections) {
            for (const cmd of section.commands) {
                if (
                    cmd.name.toLowerCase() === commandName.toLowerCase() ||
                    (cmd.aliases && cmd.aliases.includes(commandName.toLowerCase()))
                ) {
                    foundCmd = cmd;
                    foundCategory = page.title;
                    break;
                }
            }
            if (foundCmd) break;
        }
        if (foundCmd) break;
    }

    if (!foundCmd) {
        foundCmd = {
            name: commandName,
            desc: "Command information",
            usage: commandName,
            aliases: [],
        };
        foundCategory = "General";
    }

    if (foundCmd.name === "transfer ownership") {
        const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle("Help for command: transfer ownership")
            .setDescription("Transfer the session ownership to another member")
            .addFields(
                {
                    name: "Usage",
                    value: `\`\`\`${prefix}transfer ownership <user>\`\`\``,
                    inline: false,
                },
                {
                    name: "Example",
                    value: "```transfer ownership @Joakim```",
                    inline: false,
                },
                {
                    name: "Aliases",
                    value: "```transferownership       to```",
                    inline: false,
                }
            );
        return { embed, components: [] };
    }

    const description =
        foundCmd.name === "sort"
            ? "Sort the queue, the queue will start over by the default, if you want it to continue from the current song you can specify it in the argument"
            : foundCmd.detailDescription || foundCmd.desc;
    const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle(`Help for command: ${foundCmd.name}`)
        .setDescription(description);

    if (foundCmd.detailFormat === "audio-filter") {
        embed.addFields(
            {
                name: "Option definitions",
                value: foundCmd.optionDefinitions.join("\n"),
                inline: false,
            },
            {
                name: "Session permissions",
                value: foundCmd.sessionPermission,
                inline: false,
            },
            {
                name: "Usage",
                value: `\`\`\`${prefix}${foundCmd.usage}\`\`\``,
                inline: false,
            },
            {
                name: "Option",
                value: `\`\`\`\n${foundCmd.options.join("\n")}\n\`\`\``,
                inline: false,
            },
            {
                name: "Examples",
                value: `\`\`\`\n${foundCmd.examples.join("\n")}\n\`\`\``,
                inline: false,
            },
            {
                name: "Aliases",
                value: foundCmd.aliases
                    .map((alias) => `\`${prefix}${alias}\``)
                    .join(", "),
                inline: false,
            }
        );
        return { embed, components: [] };
    }

    if (foundCmd.detailFormat === "permission") {
        if (foundCmd.includePermissions) {
            const permissions = Object.values(AVAILABLE_PERMISSIONS)
                .map(({ name, description: permissionDescription }) =>
                    `\`${name}\` - ${permissionDescription}`
                )
                .join("\n");
            embed.addFields({
                name: "Available permissions",
                value: permissions || "No available permissions",
                inline: false,
            });
        }
        embed.addFields({
            name: "Option definitions",
            value: foundCmd.optionDefinitions.join("\n"),
            inline: false,
        });
        embed.addFields({
            name: "Usage",
            value: `\`\`\`${prefix}${foundCmd.usage}\`\`\``,
            inline: false,
        });
        embed.addFields({
            name: "Options",
            value: `\`\`\`\n${foundCmd.options.join("\n")}\n\`\`\``,
            inline: false,
        });
        if (foundCmd.examples?.length) {
            embed.addFields({
                name: "Examples",
                value: `\`\`\`\n${foundCmd.examples.join("\n")}\n\`\`\``,
                inline: false,
            });
        }
        if (foundCmd.aliases?.length) {
            embed.addFields({
                name: "Aliases",
                value: formatAliasesBlock(foundCmd.aliases),
                inline: false,
            });
        }
        return { embed, components: [] };
    }

    if (foundCmd.detailFormat === "command") {
        if (foundCmd.usage) {
            const usages = Array.isArray(foundCmd.usage)
                ? foundCmd.usage
                : [foundCmd.usage];
            embed.addFields({
                name: "Usage",
                value: usages
                    .map((usage) => `\`\`\`${prefix}${usage}\`\`\``)
                    .join("\n"),
                inline: false,
            });
        }
        if (foundCmd.options?.length) {
            embed.addFields({
                name: "Options",
                value: `\`\`\`\n${foundCmd.options.map((option) => `--${option}`).join("\n")}\n\`\`\``,
                inline: false,
            });
        }
        if (foundCmd.examples?.length) {
            embed.addFields({
                name: "Examples",
                value: foundCmd.examples
                    .map((example) => `\`\`\`${example}\`\`\``)
                    .join("\n"),
                inline: false,
            });
        }
        if (foundCmd.aliases?.length) {
            embed.addFields({
                name: "Aliases",
                value: formatAliasesBlock(foundCmd.aliases),
                inline: false,
            });
        }
        return { embed, components: [] };
    }

    if (foundCmd.detailFormat === "setting") {
        embed.setURL(
            `https://www.jockiemusic.com/commands.html?q=${encodeURIComponent(foundCmd.name)}&selected=${encodeURIComponent(foundCmd.name)}&expanded=true`
        );
        if (foundCmd.templateVariables) {
            embed.addFields({
                name: "Template Variables",
                value: foundCmd.templateVariables,
                inline: false,
            });
        }
        embed.addFields({
            name: "Option definitions",
            value: foundCmd.optionDefinitions.join("\n"),
            inline: false,
        });
        embed.addFields({
            name: "Usage",
            value: `\`\`\`${prefix}${foundCmd.usage}\`\`\``,
            inline: false,
        });
        embed.addFields({
            name: "Options",
            value: `\`\`\`\n${foundCmd.options.join("\n")}\n\`\`\``,
            inline: false,
        });
        embed.addFields({
            name: "Examples",
            value: foundCmd.examples
                .map((example) => `\`\`\`${example}\`\`\``)
                .join("\n"),
            inline: false,
        });
        embed.addFields({
            name: "Aliases",
            value: formatAliasesBlock(foundCmd.aliases),
            inline: false,
        });
        return { embed, components: [] };
    }

    // Option definitions section
    if (foundCmd.name === "sort") {
        let optionDefs = "";
        optionDefs += "`reverse` - Reverse the sort type, this would change length from shortest to longest track\n";
        optionDefs += "`length` - Sort by track length\n";
        optionDefs += "`title` - Sort by track title\n";
        embed.addFields({ name: "Option definitions", value: optionDefs || "No option definitions", inline: false });
    }

    // Session permissions section
    if (foundCmd.name === "permission") {
        const permissions = Object.values(AVAILABLE_PERMISSIONS)
            .map(({ name, description: permissionDescription }) =>
                `\`${name}\` - ${permissionDescription}`
            )
            .join("\n");
        embed.addFields({
            name: "Available permissions",
            value: permissions || "No special permissions required",
            inline: false,
        });
    }
    if (foundCmd.name === "sort") {
        embed.addFields({
            name: "Session permissions",
            value: "`index queue` - Required to execute the command",
            inline: false,
        });
    }

    // Usage section
    let usageText = "";
    if (foundCmd.name === "permission") {
        usageText += `\`\`\`${prefix}permission allow <role|user|everyone> <permission> [--session|--server|--self]\`\`\`\n`;
        usageText += `\`\`\`${prefix}permission deny <role|user|everyone> <permission> [--session|--server|--self]\`\`\`\n`;
        usageText += `\`\`\`${prefix}permissions allow all <role|user|everyone> [scope]\`\`\`\n`;
        usageText += `\`\`\`${prefix}permissions deny all <role|user|everyone> [scope]\`\`\`\n`;
        usageText += `\`\`\`${prefix}permissions reset <role|user|everyone|all> [scope]\`\`\`\n`;
        usageText += `\`\`\`${prefix}permissions [role|user|everyone] [--session|--server|--self]\`\`\`\n`;
    } else if (foundCmd.name === "sort") {
        usageText = "```e!sort <sort type> <start over>```";
    } else {
        const usages = Array.isArray(foundCmd.usage)
            ? foundCmd.usage
            : [foundCmd.usage || foundCmd.name];
        usageText = usages
            .map((usage) => `\`\`\`${prefix}${usage}\`\`\``)
            .join("\n");
    }
    embed.addFields({ name: "Usage", value: usageText, inline: false });

    if (foundCmd.options?.length) {
        embed.addFields({
            name: "Options",
            value: foundCmd.options.map((option) => `\`${option}\``).join("\n"),
            inline: false,
        });
    }

    // Option section (for commands with options)
    if (foundCmd.name === "sort") {
        embed.addFields({ name: "Option", value: "`--reverse`", inline: false });
    } else if (foundCmd.name === "permission") {
        embed.addFields({
            name: "Options",
            value:
                "`session` - Current voice-channel session, shared across Euphie bots (default)\n" +
                "`server` - Server-wide permissions (server admins only)\n" +
                "`self` - Your own permissions",
            inline: false,
        });
    }

    // Examples section
    let examples = "";
    if (foundCmd.name === "sort") {
        examples += `\`\`\`sort length\`\`\`\n`;
        examples += `\`\`\`sort title false\`\`\`\n`;
    } else if (foundCmd.name === "permission") {
        examples += `\`\`\`${prefix}permission allow everyone add track\`\`\`\n`;
        examples += `\`\`\`${prefix}permission allow @Joakim remove track\`\`\`\n`;
        examples += `\`\`\`${prefix}permission allow @DJ change volume --server\`\`\`\n`;
    } else if (foundCmd.examples?.length) {
        examples += foundCmd.examples
            .map((example) => `\`\`\`${prefix}${example}\`\`\``)
            .join("\n");
    } else if (foundCmd.usage) {
        const exampleUsage = Array.isArray(foundCmd.usage)
            ? foundCmd.usage[0]
            : foundCmd.usage;
        examples += `\`\`\`${prefix}${exampleUsage}\`\`\`\n`;
    }
    if (examples) {
        embed.addFields({ name: "Examples", value: examples, inline: false });
    }

    // Aliases section
    if (foundCmd.aliases && foundCmd.aliases.length > 0) {
        embed.addFields({ name: "Aliases", value: foundCmd.aliases.map(a => `\`${prefix}${a}\``).join(", "), inline: false });
    }

    // Category section
    if (foundCmd.name !== "sort") {
        embed.addFields({ name: "Category", value: foundCategory, inline: false });
    }

    const backButton = new ButtonBuilder()
        .setCustomId("help_nav_back")
        .setLabel("← Back to Directory")
        .setStyle(ButtonStyle.Secondary);

    const row = new ActionRowBuilder().addComponents(backButton);

    return { embed, components: [row] };
}

function getCommandHelpInfo(commandName) {
    const normalize = (value) =>
        String(value || "")
            .toLowerCase()
            .replace(/[-_]/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    const normalizedName = normalize(commandName);

    for (const page of HELP_PAGES) {
        for (const section of page.sections) {
            for (const command of section.commands) {
                if (
                    normalize(command.name) === normalizedName ||
                    command.aliases?.some(
                        (alias) => normalize(alias) === normalizedName
                    )
                ) {
                    return command;
                }
            }
        }
    }

    return null;
}

module.exports = {
    aliases: ["h"],
    data: new SlashCommandBuilder()
        .setName("help")
        .setDescription("Show all commands and interactive directory")
        .addStringOption((opt) =>
            opt.setName("query")
                .setDescription("Command name, category, or page number (1-15)")
                .setRequired(false)
        ),

    async execute(interaction) {
        const guildId = interaction.guild?.id;
        const currentPrefix = getPrefix(guildId);
        const rawArg = (interaction.args?.join(" ") || interaction.options?.getString("query") || "").toLowerCase().trim();

        if (rawArg === "permission") {
            return interaction.reply({
                embeds: [buildPermissionHelpSearchEmbed()],
                components: buildPermissionHelpSearchComponents(),
                fetchReply: true,
            });
        }

        // 1. Direct page number: e!help 2 / e!help 10
        if (/^(?:[1-9]|1[0-5])$/.test(rawArg)) {
            const pageNum = parseInt(rawArg, 10);
            const embed = buildPageEmbed(pageNum);
            const components = buildPageComponents(pageNum);

            const msg = await interaction.reply({
                embeds: [embed],
                components: components,
                fetchReply: true,
            });

            if (msg?.id) {
                saveHelpSession(msg, { page: pageNum, userId: interaction.user.id }, guildId);
            }
            return;
        }

        // 2. Direct category or command query: e!help profile / e!help prefix / e!help music
        if (rawArg) {
            // Check if the query matches a help category.
            const catIndex = HELP_PAGES.findIndex(
                p => p.title.toLowerCase() === rawArg ||
                     (rawArg === "prefix" && p.title === "Prefix") ||
                     (rawArg === "profile" && p.title === "Profile")
            );

            if (catIndex !== -1) {
                const pageNum = catIndex + 1;
                const embed = buildPageEmbed(pageNum);
                const components = buildPageComponents(pageNum);

                const msg = await interaction.reply({
                    embeds: [embed],
                    components: components,
                    fetchReply: true,
                });

                if (msg?.id) {
                    saveHelpSession(msg, { page: pageNum, userId: interaction.user.id }, guildId);
                }
                return;
            }

            // Command detail lookup
            const { embed, components } = buildCommandDetailEmbed(rawArg, currentPrefix);
            const msg = await interaction.reply({
                embeds: [embed],
                components: components,
                fetchReply: true,
            });

            if (msg?.id) {
                saveHelpSession(msg, { page: 1, userId: interaction.user.id, inDetail: true }, guildId);
            }
            return;
        }

        // 3. Default Overview (Page 1: Meta, matching screenshot)
        const embed = buildPageEmbed(1);
        const components = buildPageComponents(1);

        const msg = await interaction.reply({
            embeds: [embed],
            components: components,
            fetchReply: true,
        });

        if (msg?.id) {
            saveHelpSession(msg, { page: 1, userId: interaction.user.id }, guildId);
        }
    },

    /**
     * Handle interactive dropdown & navigation buttons
     */
    async handleInteraction(interaction, client) {
        const messageId = interaction.message?.id;
        const session = helpSessions.get(messageId) || { page: 1, userId: interaction.user.id };
        const currentPrefix = getPrefix(interaction.guild?.id);

        if (
            interaction.isStringSelectMenu() &&
            interaction.customId === "help_permission_search_select"
        ) {
            const selection = Number(interaction.values[0]);
            const selectedCommand =
                PERMISSION_HELP_SEARCH_ENTRIES[selection - 1]?.name;
            if (!selectedCommand) {
                throw new Error(
                    `Invalid permission help selection: ${interaction.values[0]}`
                );
            }
            const { embed } = buildCommandDetailEmbed(
                selectedCommand,
                currentPrefix
            );
            return interaction.reply({ embeds: [embed] });
        }

        // 1. Dropdown command selection
        if (interaction.isStringSelectMenu() && interaction.customId === "help_command_select") {
            const selectedCmd = interaction.values[0];
            const { embed, components } = buildCommandDetailEmbed(selectedCmd, currentPrefix);
            return interaction.reply({
                embeds: [embed],
                components: components,
                flags: MessageFlags.Ephemeral,
            });
        }

        // 2. Return from detail view to current page
        if (interaction.isButton() && interaction.customId === "help_nav_back") {
            session.inDetail = false;
            const embed = buildPageEmbed(session.page);
            const components = buildPageComponents(session.page);
            return await updateHelpMessage(interaction, session, {
                embeds: [embed],
                components: components,
            });
        }

        // 3. Pagination buttons: <<, <, >, >>
        let targetPage = session.page;

        if (interaction.customId === "help_nav_first") {
            targetPage = 1;
        } else if (interaction.customId === "help_nav_prev") {
            targetPage = Math.max(1, session.page - 1);
        } else if (interaction.customId === "help_nav_next") {
            targetPage = Math.min(TOTAL_PAGES, session.page + 1);
        } else if (interaction.customId === "help_nav_last") {
            targetPage = TOTAL_PAGES;
        }

        session.page = targetPage;
        session.inDetail = false;

        const embed = buildPageEmbed(targetPage);
        const components = buildPageComponents(targetPage);

        return await updateHelpMessage(interaction, session, {
            embeds: [embed],
            components: components,
        });
    },
    buildCommandDetailEmbed,
    getCommandHelpInfo,
};
