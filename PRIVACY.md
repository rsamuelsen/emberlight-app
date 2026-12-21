# What Emberlight reads, sends and keeps

Plain answers, with links to the code that does each thing. "The app" means Emberlight Companion.

## The addon

World of Warcraft addons can't reach the internet. The Emberlight addon only talks to other guild
members' Emberlight addons through the game's own addon channel, and keeps its data in the game's
normal saved file (`WTF/Account/<account>/SavedVariables/Emberlight.lua`). That's all.

Since addon 0.8.13 it also writes your characters' **professions** into that file: each profession
with its level ("Mining 64 / 125"), and the recipes the character knows, read when you open a
profession window ([`Professions.lua`](Emberlight/Core/Professions.lua)). Only reading: it never
opens a window or changes a filter. To stop it, type `/emberlight professions off` in game; the
website then drops your characters' professions at your next sync. `/emberlight professions on`
starts it again, and `/emberlight professions` shows what it has recorded. It also notes each
recipe's materials as the window lists them.

So that members without the app still appear on the website, the addon also tells **guildmates
who are online** your character's professions, levels and recipe numbers, over the same hidden
guild channel guild events use. Their addon keeps it, and their Emberlight app uploads it; the
website keeps your own app's report first whenever you use the app. Nothing else about you is
shared this way, and with sharing off (the Crafting page's "Share my professions" button, or
`/emberlight professions off`) your addon tells them your list is empty instead. Your addon in
turn keeps what guildmates' addons share (for up to two weeks), and your app uploads it.

The app also downloads **crafting requests** (what guild members asked for on the website that one
of your characters can make, and your own requests) into `Emberlight_Data/Crafting.lua`, so the
addon can show them under Crafting in its window. They hold character names, what was asked for,
and the asker's note.

Since addon 0.8.14, when an **officer** (the guild master, a Flame Keeper or an Officer Alt) opens
the guild bank, their addon reads the **guild bank's log**, the same lines the game's own Log tabs
show (who put in or took out which gold or items, about how long ago) and how much gold the bank
holds, into that file ([`GuildBank.lua`](Emberlight/Core/GuildBank.lua)). Only reading: it never
moves, deposits or withdraws anything and sends nothing to other players. Their app uploads it, and
on the website every line waits until an officer approves it; approved gold deposits show the
giver's name and total in the vault's Hall of givers. `/emberlight bank off` stops it.

Since addon 1.0.6, **every member's** addon reads the guild bank's log when they open the guild bank,
not only officers', and their app uploads it, so the website can fill in the guild's crafting orders
by itself (an Artisan's made items put in, materials taken out or put back). The website trusts a
regular member's reading less: a line only one member's game has seen waits as uncertain, and what
lies in the bank is taken only from officers' and Artisans' readings. Officers can stop one member's
uploads. `/emberlight bank off` stops it for you. The crafting file above now also holds each order's
deadline, how many are handed over, and the materials one craft needs.

Since addon 0.9.0 the addon tells guildmates online **which version of the addon** you use, so
an addon that is out of date can say so when you log in, and officers can see who uses it. The app
also writes the guild's newest addon version into the game's data folder when it checks for updates. Officers
can also send a short **grand message** that shows on the screen of guildmates online.

The **guild map** (0.9.0) is **on unless you switch it off** in the addon's Settings (or with
`/emberlight map off`); the first time, the addon says so in chat. While it is on, your addon tells guildmates online where your character is
on the map, about every 10 seconds while you move, never inside a dungeon, raid or battleground,
and you see the guildmates who also switched it on. Nothing about where you were is saved, by the
addon or anyone else's, and the app never sends it to the website. Switch it off and your flame
disappears from their maps.

## The app: what it reads on your computer

| What | Why | Sent anywhere? |
|---|---|---|
| Where WoW and Battle.net are installed (Blizzard's own registry entries, then the usual folders) | To find the game and start it through Battle.net, which signs you in (on a Mac the client is started directly first) ([`paths.rs`](sync/src/paths.rs)) | No |
| The addon's saved file, `Emberlight.lua`, for each WoW account in the game folder | To pick up what you posted in game | Only your own posts (see below) |
| The names of the character folders the game makes under `WTF/Account` | To suggest characters you might link on the website | **No**, shown in the app only |
| Battle.net’s `.flavor.info` and `.build.info`, and client filenames in the chosen game folder | To recognise Forever, show its version and find the game client | No |
| The installed addon's version, and `Emberlight_Data` | To offer updates and show events | No |
| Which programs are running, every 3 seconds, on your computer only | To notice WoW opening and closing, so it never changes addon files while you play and syncs after you log out, and whether Battle.net is open when you press Play ([`wow.rs`](sync/src/wow.rs)) | No |
| Battle.net's own log files, for a few seconds after you press Play while Battle.net was closed (Windows only) | Only to see whether Battle.net has started the game, so it is not asked twice. Nothing else in them is kept | No |

It never writes to your saved files. The only game folders it changes are
`Interface/AddOns/Emberlight` (when it installs an addon update; the previous version is kept so you
can go back) and `Interface/AddOns/Emberlight_Data`.

**Officers only:** when the signed-in member is a guild officer on the website, each sync also
downloads the guild's member list for the addon's in-game roster check (each member's verified
character names, which one is their main, and the rank that goes with their Discord rank; no
Discord names or ids) and writes it to `Emberlight_Data/Roster.lua`. For anyone else that file holds
no list, and a list written earlier is removed at the next sync. Nothing is sent back.

## The app: what it sends, where and when

**Everything goes to one place: the guild's website, `https://emberlightrp.com`.** Nothing else, over
HTTPS only ([`api.rs`](sync/src/api.rs)). The app's window is locked so it can't contact anything
itself ([`tauri.conf.json`](launcher/src-tauri/tauri.conf.json), the `csp` line). There is no
tracking, analytics or crash reporting.

| When | What |
|---|---|
| You sign in | Your browser opens the website, which sends you to Discord. Discord is asked only for your name and id and your roles on the Emberlight server. The website throws Discord's access token away straight after. The app never sees your Discord or Battle.net password. |
| A sync: when the app opens (unless it synced a few minutes ago), when you press Play or Sync now, and after you log out of WoW | Uploads the posts and replies **your own linked characters** wrote in the addon ([`flow.rs`](sync/src/flow.rs)). If you're an officer, also the posts you removed in game. Also up to 50 "verification sightings" from the last week, only from older addons (the in-game `/emberlight verify CODE` was dropped on 26 November 2026): your addon notes the character name and code another member typed, and the app passes it on. And your own linked characters' professions and known recipes, for the website's Professions page, which every guild member can see, plus the professions guildmates' addons shared with yours in game (only members' verified characters are accepted). Also the guild bank log your addon read in the last 30 days (since addon 1.0.6 for every member, before only for officers). Then it downloads the guild's posts. |
| About every 3 minutes while you are signed in, and when the window returns if its information is older than 3 minutes | Asks for guild events, announcements and your linked characters. Overlapping refreshes are combined. |
| When the app opens and every 4 hours | Asks whether there's a newer addon or app. No sign-in and nothing about you is sent. |
| You press "I'll join" or "I can't attend" on an event (Companion 0.4.15) | Sends that one answer, with the event and the linked character you chose, to the website, the same request the website's own answer buttons send. Nothing is sent until you press. A character has one answer per event, and the newest replaces the older. |
| You sign out | Ends your session on the website. |

## What's kept

**On your computer:**
- A settings file in the app's folder (`%APPDATA%\org.emberlight.launcher\settings.json` on
  Windows): your WoW folder, game version, your name in the Emberlight Discord and your Discord id,
  and the result of the last sync.
- Window size and position, alert/reminder preferences, and which announcements you have read (kept in the app's settings file and in the app window's own storage). Read marks and reminder history are kept separately for each Discord account, on this computer only. They are never sent to the guild or counted as activity.
- If you choose Start with Windows, a normal startup registration is added. It is off by default and can be switched off in Settings.
- Your sign-in, in **Windows Credential Manager** (the Mac keychain on a Mac) under "Emberlight
  Launcher". It stops working after 14 days, or when you sign out.

**On the guild's website:** your Discord id and name, your guild roles, a scrambled (hashed) copy
of your sign-in so the real one is never stored, one "signed in" line per day, and whatever you
post. The website doesn't store IP addresses; like any website, its host (Cloudflare) sees them
in its normal logs.

**Activity.** The guild's officers can see when each member last visited the website, and, from the
guild's Discord bot, when they last wrote a message anywhere in the Discord server (never the
text), on how many of the last 30 days they wrote one, and when they were last online there.
Since addon 0.8.15 they can also see when each member's characters were last in game: the addon
notes, to the hour, what the game's own guild window already shows every guild member (who is
online, and how long others have been offline), and the app sends it to the website. Since addon
1.0.8 it also notes each character's level from that same list, which members see on the guild's
roster and character cards. Only character names, times and levels; notes and zones are never
read. Using the app or the sync tool itself never counts as activity.

## Things you can switch off

In the app's Settings: installing addon updates by itself ("Update the addon by itself"), Windows
new-event alerts, personal event reminders (15 minutes or one hour), starting quietly with Windows, and staying in the tray (beside the clock) when you close the window. The app
never installs a new version of itself on its own: it shows an **Update** button and waits for
you. The bug-report button copies a limited summary to your clipboard, never sends it. Account names, Discord IDs, tokens, personal folder paths and identifying error details are excluded.

If you quit the app from the tray, it does nothing until you open it again or your next sign-in if you chose Start with Windows.

## Removing it

Uninstall "Emberlight Companion" from Windows Settings, Apps. To remove the addon, delete the
`Emberlight` and `Emberlight_Data` folders from `Interface/AddOns`.
