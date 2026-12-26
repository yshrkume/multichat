# Contributing to Multichat

Issues and pull requests are welcome in English or Japanese.

## Check a change

You need an Apple silicon Mac, Node.js 26, Python 3, Xcode Command Line Tools, `shellcheck` and `actionlint`.

```sh
brew install shellcheck actionlint
scripts/check
```

To run part of it, name the checks. On Linux, run `scripts/check static app`.

CI runs the same script. It adds the macOS checks when you change `release` or `scripts`, and installs the app with Homebrew when you change `Casks`. CI does not open your version of the app, so say in the pull request how you tested anything that people can see.

## Test in the app

Run the app [from source](README.md#run-from-source) with its own data folder. Never test with the profile of an installed Multichat.

`scripts/verify-app` drives a signed build against simulated services. It needs Xcode 26 or later and a Developer ID Application certificate, and it opens windows on your desktop. It saves its logs and screenshots in `release/dist/verify/`.

It cannot test dragging icons, Japanese input, real sleep or real notifications. Try those by hand when you change them.

## Fix an unread count

Sites change their titles and markup. The code that reads counts is in [app/service-preload.js](app/service-preload.js), and [tests/unread.test.js](tests/unread.test.js) lists the titles it accepts.

1. Add the new title to the test. Replace names and message text with placeholders.
2. Run `node --test tests/unread.test.js` and see it fail.
3. Change the reader. Return `null` when a count is unclear, never a guess.

## Send a pull request

Start commit subjects with a [Conventional Commits](https://www.conventionalcommits.org/) type, such as `fix(unread): ...`. CI checks this.

Never include a screenshot, log or title that shows a real message, name or account.
