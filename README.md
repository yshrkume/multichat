<p align="center"><img src=".github/assets/icon.png" width="96" alt=""></p>

<h1 align="center">Multichat</h1>

<p align="center">
  <a href="https://github.com/yshrkume/multichat/actions/workflows/checks.yml"><img src="https://github.com/yshrkume/multichat/actions/workflows/checks.yml/badge.svg?branch=main&amp;event=push" alt="Checks"></a>
</p>

<p align="center">
  <strong>Slack, Gmail, Chatwork, Discord and Messenger in one Mac window</strong><br>
  Each account gets its own process and sign-in. The sidebar is one column of icons.
</p>

<p align="center"><a href="#install">Install</a> · <a href="#run-from-source">Run from source</a> · <a href="docs/release.md">Build and sign (Japanese)</a> · <a href="README.ja.md">日本語</a></p>

<p align="center"><picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/window-dark.png">
  <img src=".github/assets/window-light.png" width="800" alt="The Multichat window: a column of seven account icons beside a Slack page with placeholder content">
</picture></p>

Multichat is an unofficial app. Slack, Google, Chatwork, Discord and Meta do not make or endorse it. Its interface is in Japanese.

## What it does

- **Keeps accounts apart.** Add a second Slack or Gmail and sign in separately. A white or black icon background tells two accounts of one service apart.
- **Shows unread counts.** Each icon has a badge, and the Dock shows the total. If a site changes and a count cannot be read, the icon shows a small circle instead of a wrong number.
- **Recovers without you.** Multichat reloads a service after a crash or a lost connection. If you are typing or in a call, it waits.
- **Follows Electron stable.** A daily job fails when a newer stable Electron is out.

## Install

You need an Apple silicon Mac with macOS 27.

```sh
brew tap yshrkume/multichat https://github.com/yshrkume/multichat.git
brew trust --cask yshrkume/multichat/multichat
brew install --cask yshrkume/multichat/multichat
```

Homebrew asks you to trust a cask from outside its own list, so read [the cask](Casks/multichat.rb) first. If Multichat is already in Applications, quit it and move it to Trash before you install. Your sign-ins stay. The first time you open Multichat, macOS asks whether to open an app from the Internet.

Without Homebrew, download the ZIP from the [latest release](https://github.com/yshrkume/multichat/releases/latest), open it and move Multichat to Applications. The app is signed and notarized by Apple.

From 0.8.0, Multichat updates itself. It checks GitHub every six hours, downloads a new version in the background and switches to it the next time you open Multichat. This needs an account that can change the Applications folder. To switch now, click the notification or choose Multichat → *version* に更新…. To update an older version, run `brew update && brew upgrade --cask yshrkume/multichat/multichat`. If Multichat is open, Homebrew quits it and opens the new version.

To remove it, run `brew uninstall --cask yshrkume/multichat/multichat`. Add `--zap` to move your sign-ins and settings to Trash too. They stay readable there until you empty it.

## How it compares with Ferdium

We alternated between Multichat 0.8.1 and Ferdium 7.2.3 on a Mac mini (M4 Pro, macOS 27.0.1). Each app displayed the same seven simulated chats at 1280 × 800 pixels per page. The table shows the median of five runs per app.

| | Ferdium | Multichat |
|---|---:|---:|
| Memory | 2,112 MiB | 1,450 MiB |
| Time to switch services (p95) | 78.7 ms | 50.3 ms |
| Launch | 2.03 s | 0.74 s |
| CPU while idle (share of one core) | 10.1% | 2.8% |

Each run included 100 service switches and 60 seconds of idle CPU measurement after a 30-second wait. We calculated the 95th percentile (p95) for each run. We excluded two of seven pairs of runs because of other activity on the Mac. Results may differ with real accounts.

## Run from source

You need an Apple silicon Mac and Node.js.

```sh
git clone https://github.com/yshrkume/multichat.git
cd multichat
npx electron@$(node -p 'require("./release/electron.json").version') app --user-data-dir="$HOME/multichat-dev"
```

`--user-data-dir` keeps this copy apart from an installed Multichat. Delete that folder to remove its sign-ins. Unlike the released app, this copy stores cookies unencrypted, so use test accounts.

To build an app for `/Applications`, you need macOS 27 and a Developer ID Application certificate. Follow the [release guide](docs/release.md) (Japanese).

## Use it

| To do this | Use |
|---|---|
| Open a service | ⌘1 to ⌘9 |
| Go to the next or previous service | ⌥⌘→ or ⌥⌘←. ⌃Tab and ⌃⇧Tab also work. |
| Find a service by name | ⌥⌘K |
| Reload the page | ⌘R |
| Add an account | **＋** at the bottom of the sidebar |
| Rename, mute, reorder, or change the icon background | Right-click the icon |
| Remove an account | Right-click the icon → 削除…. This deletes its sign-in and settings on this Mac only. |
| Move the window | Drag an empty part of the icon column, or the thin border around the page. In 0.4.3 and earlier, drag the title bar. |
| Move your sign-ins to another Mac | サービス menu → ログインを別の Mac へ書き出す…, then 別の Mac のログインを取り込む… on the other Mac |
| Open Multichat when you start your Mac | Multichat menu → ログイン時に開く |
| Quit | ⌘Q. Closing the window keeps Multichat running. |

The export is one encrypted file, and Multichat shows its code once. Anyone with both can use your accounts, so delete the file after you import it. Importing replaces the accounts and sign-ins on that Mac. Gmail keeps its settings and position in the list. Sign in to Gmail on the new Mac, even when importing an older export. Google cookies are excluded even if you used Google to sign in to Slack or another service. Other services may still ask you to sign in, and Messenger may ask for the PIN of your encrypted chats.

Search opens the column and shows each account's name and shortcut:

<p align="center"><img src=".github/assets/search.png" width="488" alt="The search drawer in light and dark mode"></p>

## Privacy

Multichat has no server and no analytics. To look for updates, an installed app downloads a file from GitHub, so GitHub sees your IP address. Each service loads its own website and stores its sign-in in the data folder on your Mac. That is `~/Library/Application Support/Multichat` for an installed app, or the `--user-data-dir` you chose when you run from source. Multichat reads page titles, unread labels and connection state on your Mac. It does not record messages.

## Contribute

[Report a problem](https://github.com/yshrkume/multichat/issues) or read the [contributor guide](CONTRIBUTING.md). Report security problems [in private](SECURITY.md). Multichat is [MIT licensed](LICENSE).

The service names and logos belong to their owners. They appear only to identify each service.
