import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { findStoreLazy } from "@webpack";
import { React, UserProfileStore, UserStore, useStateFromStores } from "@webpack/common";

const directory = findStoreLazy("BadgeDirectoryStore");

const prefix = "local-badge:";
const listeners = new Set();
const isLocalId = id => typeof id === "string" && id.startsWith(prefix);
const isSelf = id => !!id && id === UserStore.getCurrentUser()?.id;
const storageKey = userId => `local-badges:${userId}`;
const readSelection = userId => userId ? localStorage.getItem(storageKey(userId)) ?? "[]" : "[]";

function subscribe(listener) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const archiveUrl = "https://raw.githubusercontent.com/Riyoway/discord-badges-assets/main/data/badges.json";
const archiveCacheKey = "local-badges:archive";
const logger = new Logger("Larpify");
const archiveOrigins = new Set(["https://discord.com", "https://cdn.discordapp.com", "https://media.discordapp.net"]);

const families = {
    nitro: 1, "server-boost": 12, gifting: 17, "account-age": 18,
    streaming: 19, "game-time": 20, "game-variety": 21,
};

const profileKeys = {
    "discord-staff": 22, "partnered-server-owner": 2, "hypesquad-events": 4,
    "hypesquad-bravery": 5, "hypesquad-brilliance": 6, "hypesquad-balance": 7,
    "bug-hunter-level-1": 8, "bug-hunter-level-2": 9, "early-supporter": 11,
    "early-verified-bot-developer": 10, "moderator-programs-alumni": 3,
    "active-developer": "active_developer", "discord-nitro": 1,
    "completed-a-quest": 14, "legacy-username": 13, "orbs-apprentice": 16,
};

let archiveRows = [];
let archiveRequest;

function updateArchive(entries) {
    if (!Array.isArray(entries)) return false;
    const rows = new Map();

    for (const entry of entries) {
        const { slug, category, name, cdn_url: url, milestone } = entry ?? {};
        if (typeof slug !== "string" || typeof category !== "string" ||
            typeof name !== "string" || !name.trim() || typeof url !== "string") continue;
        if (!/^[a-z0-9-]+$/.test(slug)) continue;

        let origin;
        try {
            origin = new URL(url).origin;
        } catch {
            continue;
        }
        if (!archiveOrigins.has(origin)) continue;

        const family = Object.hasOwn(families, category) ? families[category] : null;
        const legacyId = slug.replaceAll("-", "_");
        let key = family === null ? String(profileKeys[slug] ?? legacyId) : `tier:${family}:${slug}`;
        if (slug === "server-boost-1") key = "12";

        const duration = typeof milestone === "string" ? milestone : "";
        let profileId = {
            "discord-staff": "staff",
            "partnered-server-owner": "partner",
            "hypesquad-events": "hypesquad",
            "hypesquad-bravery": "hypesquad_house_1",
            "hypesquad-brilliance": "hypesquad_house_2",
            "hypesquad-balance": "hypesquad_house_3",
            "early-verified-bot-developer": "verified_developer",
            "moderator-programs-alumni": "certified_moderator",
            "discord-nitro": "premium",
            "completed-a-quest": "quest_completed",
            "orbs-apprentice": "orb_profile_badge",
        }[slug] ?? legacyId;

        if (category === "server-boost") profileId = `guild_booster_lvl${slug.split("-").at(-1)}`;
        if (category === "nitro") profileId = `premium_tenure_${parseInt(duration, 10)}_month_v2`;

        const familyName = category.split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
        const title = family !== null && category !== "server-boost" ? `${familyName} · ${name}` : name;
        rows.set(key, { key, family, name, title: duration ? `${title} (${duration})` : title, url, profileId });
    }

    if (!rows.size) return false;
    archiveRows = [...rows.values()];
    listeners.forEach(listener => listener());
    return true;
}

async function refreshArchive(signal) {
    try {
        const response = await fetch(archiveUrl, {
            cache: "no-cache",
            credentials: "omit",
            signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        });
        if (!response.ok) throw new Error(`Badge archive returned HTTP ${response.status}`);
        const entries = await response.json();
        if (signal.aborted) return;
        if (!updateArchive(entries)) throw new Error("Badge archive contains no usable entries");
        localStorage.setItem(archiveCacheKey, JSON.stringify(entries));
    } catch (error) {
        if (!signal.aborted) logger.warn("Could not refresh the badge archive", error);
    }
}

function useLocalBadges(userId) {
    const ownId = isSelf(userId) ? userId : undefined;
    const saved = React.useSyncExternalStore(subscribe, () => readSelection(ownId));
    const archive = React.useSyncExternalStore(subscribe, () => archiveRows);
    const catalog = useStateFromStores(
        [directory],
        () => ownId ? directory.getBadges(ownId) : [],
        [ownId],
        (a, b) => a.length === b.length && a.every((badge, i) => badge === b[i])
    );
    const profile = useStateFromStores(
        [UserProfileStore],
        () => ownId ? UserProfileStore.getUserProfile(ownId) : undefined,
        [ownId]
    );
    if (!ownId) return [];

    const shown = new Set(JSON.parse(saved));
    const owned = new Set(catalog.filter(badge => badge.owned).map(badge => String(badge.badge_id)));
    const earned = new Set(profile?.badges?.map(badge => badge.id));
    const candidates = new Map();

    if (earned.has("staff_hidden") || earned.has("staff_personal")) owned.add("22");
    if (earned.has("premium") || [...earned].some(id => id.startsWith("premium_tenure_"))) owned.add("1");
    if ([...earned].some(id => id.startsWith("guild_booster_lvl"))) owned.add("12");

    const archivedTiers = new Map(archive.filter(row => row.family !== null).map(row => [
        `${row.family}:${row.name.toLowerCase()}`, row,
    ]));

    for (const row of archive) {
        if (!owned.has(row.key) && !earned.has(row.profileId)) {
            candidates.set(row.key, { name: row.title, url: row.url });
        }
    }

    for (const badge of catalog) {
        const key = String(badge.badge_id);
        const url = badge.simple_icon_url ?? badge.complex_icon_static_url;
        if (!owned.has(key) && url && !badge.tiers?.length) candidates.set(key, { name: badge.name, url });

        for (const tier of badge.tiers ?? []) {
            const archiveRow = archivedTiers.get(`${key}:${tier.name?.toLowerCase()}`);
            const tierId = archiveRow?.key ?? `tier:${key}:${tier.key}`;
            const icon = tier.simple_icon_url ?? tier.complex_icon_static_url;
            if (badge.owned && tier.key === badge.current_tier) candidates.delete(tierId);
            else if (icon && !(archiveRow && earned.has(archiveRow.profileId))) {
                candidates.set(tierId, { name: archiveRow?.title ?? `${badge.name} · ${tier.name ?? tier.key}`, url: icon });
            }
        }
    }

    return Array.from(candidates, ([key, { name, url }]) => {
        const id = prefix + key;
        return { badge_id: id, name, simple_icon_url: url, owned: true, hidden: !shown.has(id) };
    });
}

export default definePlugin({
    name: "Larpify",
    description: "Shows unearned badges on your own profile using Discord's Customize Badges menu.",
    authors: [{ name: "Local", id: 0n }],

    patches: [
        {
            find: '"BadgeCustomizationPopout"',
            replacement: [
                {
                    match: /(\{fixedBadges:\i,reorderableBadges:\i,hiddenBadges:\i\}=)(\(0,\i\.\i\)\(\))/,
                    replace: "$1$self.useCustomizeRows($2)",
                },
                {
                    match: /role:"group",(?="aria-label":\i\.intl\.string\([^)]*\),children:\[\i&&\(0,\i\.jsx\)\("div",\{ref:)/,
                    replace: '$&style:{maxHeight:"min(42vh, 280px)",overflowY:"auto"},',
                },
                {
                    match: /if\(0===(\i)\.length&&!(\i)\)return null;(?=let \i=\i\?0:Math\.max\(\1\.length-6,0\))/,
                    replace: "const localBadges=$self.useProfileBadges(arguments[0].displayProfile?.userId);if(0===$1.length&&!$2&&!localBadges.length&&!($self.isSelf(arguments[0].displayProfile?.userId)&&arguments[0].popoutAnchorRef))return null;",
                },
                {
                    match: /\[(\i)\.slice\(0,6\)\](?=,\(0,\i\.jsx\)\(\i\.Fragment)/,
                    replace: "[[...$1.slice(0,6),...localBadges]]",
                },
                {
                    match: /onClick:\i=>\{(?=if\(\i\(\{action:"PRESS_BADGE"\}\),\(0,\i\.\i\)\(\{badgeId:\(0,\i\.\i\)\((\i)\.id\))/,
                    replace: "$&if($self.isLocalId($1.id))return;",
                },
                {
                    match: /onMouseEnter:\(\)=>\{(?=(\i)\.id===\i\.\i&&.{0,220}?"HOVER_BADGE")/,
                    replace: "$&if($self.isLocalId($1.id))return;",
                },
            ],
        },
        {
            find: '"badge-customization-context"',
            replacement: [
                {
                    match: /(function \i\((\i)\)\{\i\((\i)\.badge_id\),)(?=\(0,\i\.\i\)\(\{badgeId:\3\.badge_id,hidden:\2)/,
                    replace: "$1!$self.setHidden($3.badge_id,$2)&&",
                },
                {
                    match: /(label:(\i)\.name,children:\[)(?=\(0,\i\.jsx\)\(\i\.\i,\{id:"view-badge-details")/,
                    replace: "$1!$self.isLocalId($2.badge_id)&&",
                },
            ],
        },
    ],

    start() {
        archiveRequest?.abort();
        const controller = new AbortController();
        archiveRequest = controller;
        try {
            updateArchive(JSON.parse(localStorage.getItem(archiveCacheKey) ?? "null"));
        } catch {
            // A bad cache does not prevent the startup fetch.
        }
        void refreshArchive(controller.signal);
    },

    stop() {
        archiveRequest?.abort();
        archiveRequest = undefined;
    },

    isSelf,
    isLocalId,

    useCustomizeRows(groups) {
        const local = useLocalBadges(UserStore.getCurrentUser()?.id);
        return {
            ...groups,
            fixedBadges: [...groups.fixedBadges, ...local.filter(badge => !badge.hidden)],
            hiddenBadges: [...groups.hiddenBadges, ...local.filter(badge => badge.hidden)],
        };
    },

    useProfileBadges(userId) {
        return useLocalBadges(userId).filter(badge => !badge.hidden).map(badge => ({
            id: badge.badge_id,
            description: badge.name,
            iconSrc: badge.simple_icon_url,
        }));
    },

    setHidden(id, hidden) {
        if (!isLocalId(id)) return false;
        const userId = UserStore.getCurrentUser()?.id;
        if (!userId) return true;
        const selected = new Set(JSON.parse(readSelection(userId)));
        if (hidden) selected.delete(id);
        else selected.add(id);
        localStorage.setItem(storageKey(userId), JSON.stringify([...selected]));
        listeners.forEach(listener => listener());
        return true;
    },
});