# Tests

The `test` folder is not part of the packaged app (`build.files` in `package.json` lists `resources` and `src` only).

## Unit checks

```
npm test
```

runs `test/unit/run.js`: every `*-check.js` in `test/unit`, each in its own process, in plain node. They load the
app's modules directly, need no Electron and no trade site, and take a few seconds. `keyhook-check.js` is skipped
when the dependencies are not installed.

## End-to-end suites (Windows)

The suites in `test/e2e` drive a real, running copy of the app over the Chrome DevTools Protocol. The copy is kept
apart from an Arevtur that is installed and in use on the same machine:

- it has its own settings and profile folders, so it never reads or writes the real app's settings or log in;
- its windows are placed far off screen and never take the focus; it has no tray icon and no update check, and sends
  nothing to analytics;
- the item card's window loads `e2e/overlay/testStubs.js` first, which stands in for the keyboard hook, the
  clipboard, the key sender and the network. Nothing listens to the real keyboard, the real clipboard is never read
  or written, and no key is sent to any window;
- every search, listing fetch and whisper is answered by the test. No such request reaches the trade site. The copy
  does ask the real site for its reference lists (item types, stat names) at start, as the app does.

Path of Building itself is real: the suites that need item values ask the PoB that the copy is pointed at.

### What they need

- Windows, node 22 or later, PowerShell.
- An installed Arevtur (for Electron and the dependencies; its `src` is replaced by this repository's).
- Path of Building for PoE 2, and a build file (`.xml`) saved from it.

### Running them

```
node test/e2e/prepare.js <installed Arevtur folder> <PoB folder> <build file> [copy folder]
powershell -File test/e2e/run.ps1 [-Suites price-check,card] [-Copy <copy folder>] [-Out <output folder>]
```

`prepare.js` makes the copy (by default in `test/e2e/.copy`, which git ignores) or, if it is there already, only
brings its `src` up to date. Run it again after changing `src`. `run.ps1` starts the copy anew for each suite, writes
each suite's output to a file and prints one line per suite; it stops only processes of the copy.

| suite | what it checks | depends on the build |
| --- | --- | --- |
| `price-check` | the price check on the item card, against a made-up market of belts | no: it compares against what PoB says |
| `card` | the item card: what it shows for a copied item, where the window goes, the shortcuts | no |
| `status` | the search status line, the instant buyout filter, rate limit answers | no |
| `gone` | Travel hideout on listings that have since gone | no |
| `whisper` | the Travel hideout / Direct whisper requests | no |
| `needs` | the build panel: resistances as needs, the damage / survival slider, Must have | yes: see below |

`needs-test.js` was written against one particular character, whose build is not in the repository. Its checks on
the resistance rows and the Must have minimum expect that character's numbers (e.g. lightning resistance 30 %, 45
short of the cap) and fail with another build. The rest of it is independent of the build.

`whisper-test.js` has an optional mode (`real` as its second argument, never used by `run.ps1`) that sends one
logged-out request with a made-up token to the real trade site.

### Fixtures

- `fixtures/item-samples.js`: item texts as the game copies them. The first two are parser fixtures of Exiled
  Exchange 2.
- `fixtures/trade-stats.json.gz`: the trade site's list of stats.
- `e2e/fixtures/canned-listings.json`: six listings of a unique sword as the trade site returned them, used as the
  simulated site's answer. Sellers' names, character names, stash names and all ids were replaced.
- `e2e/fixtures/config.json`, `config-premigration.json`: the settings a suite starts from, the latter as they were
  saved before the build panel's redesign. `use-config.js` fills in the PoB folder and the build.
