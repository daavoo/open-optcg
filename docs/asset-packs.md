# Card text and art

The app ships with everything needed to play a rules-accurate game: card
numbers, stats, colours, types, and the rules the engine derived from each
card's printed text. It ships without the two things that belong to Bandai:
card images and the printed text itself, and it is not played without them:
until both are loaded, the only screen is the one that asks for them.

An **asset pack** fills that gap. It is a zip of card images plus one
`printed-text.json`, built by you, in your own browser, from Bandai's public
card list. The project never hosts one.

## Fetch it with the Get cards bookmark

A web page cannot read Bandai's site from its own, but a script running on
Bandai's card list page can. The **Get cards** link on the app's first screen
is a bookmarklet: a bookmark that runs a script on the page you click it on.
Nothing is installed.

1. Drag **Get cards** to your browser's bookmarks bar. If the bar is hidden,
   Ctrl+Shift+B (⌘+Shift+B on a Mac) shows it in Chrome, Edge and Firefox. If
   you cannot drag, choose **Copy the bookmark**, add a new bookmark by hand
   and paste what was copied as its address (URL). No browser lets a page add
   a bookmark for you, so one of these two is needed once.
2. Open Bandai's card list **from the app's _Bandai's card list_ button**, and
   click the bookmark there. A panel opens in the corner of Bandai's page.
3. Choose **Download the cards**. It fetches the printed text and about 2,000
   images (roughly 430 MB, a few minutes); the panel counts them and
   estimates the time left. You can switch to other tabs while it runs.
   Closing, reloading or browsing away from that tab stops it (the browser
   asks first), but nothing fetched is lost: run the bookmark again and it
   carries on from the images already saved.
4. When it finishes, the cards go straight into the app tab that opened the
   card list, and the browser keeps them for the next visit. Nothing is
   uploaded anywhere. The panel also offers to save them as a zip, for another
   browser or a phone. A newer pack loads from **Configure matchup**, under
   _Card text and art_.

Opened from the app, the card list keeps a handle on the app's tab
(`window.opener`); the downloader says hello through it, and once an Open
OPTCG page answers, it posts the finished pack to that page instead of saving
it. The app accepts a pack only from Bandai's origin
(`listenForGetCards` in `packages/web/src/get-cards-bookmarklet.ts`). If you
open the card list some other way, or close the app tab before the run ends,
nothing answers: the panel saves `open-optcg-assets.zip` to your downloads, and
you load it with **Load asset pack (.zip)**.

The bookmark only fetches the downloader script from the hosted site and runs
it, so it stays current without being re-added.

Each image is saved in your browser as it arrives (in IndexedDB, under
Bandai's site, like anything else that page stores), and kept after the zip
is made. So after a new set comes out, running the bookmark again fetches only
the new cards and saves a complete zip. **Forget the saved images**, in the
panel, deletes them; so does clearing that site's data in your browser. A
private window keeps nothing, so there every run starts from scratch.

After a new set, you need only its cards, not the whole zip again:

- **From the app.** _Configure matchup_, under _Card text and art_, says how
  many cards have no art yet and offers **Get only those**. It opens Bandai's
  card list with their numbers on the link (in the `#` fragment, which never
  reaches Bandai's server). Click the bookmark there: the panel offers just
  those cards, and saves `open-optcg-assets-update.zip` with their images and
  the printed text. Load it in the app as usual. The app adds the images to
  the ones it has, and the text in every zip is complete, so the pack you
  loaded before plus this zip is the whole set. This works whatever the
  browser on Bandai's side has saved.
- **From the bookmark alone.** Once the browser has saved images from an
  earlier run, the panel also offers **Only the cards this browser has not
  saved yet**, the same small zip worked out from what that browser saved
  rather than from what the app has.

**Download the cards** still saves the whole pack, as before.

It runs several downloads at once, more while Bandai's site keeps up and
fewer, after a pause, the moment it pushes back. Each failed request is
retried with a growing delay before that card is given up on, and the panel
names any card it could not get.

If the bookmark ever stops working on Bandai's page (a site can forbid
loading outside scripts), the same script still runs from the browser's
developer console: open the console on the card list page and paste the
contents of <https://daavoo.github.io/open-optcg/get-cards.js>.

### Phone or tablet: load a zip

Bookmarklets are awkward to set up on a phone, so run the bookmark on a
computer, get the zip onto the device (AirDrop, a cable, a cloud drive), then
tap **Load asset pack (.zip)** and pick it.

On iPhone and iPad, add the page to your home screen. Safari clears the storage
of a site you have not opened for a week otherwise, and you would have to load
the zip again.

### From a checkout

`pnpm assets:download` writes the same pack into `open-optcg-assets/`
(`--output=<dir>` for another folder), and a rerun fetches only what is
missing. The local builds, the tests that quote printed text and the System-1
research read that folder; zip it to load it into the page.

## Making your own pack

Any zip laid out like this loads:

```
open-optcg-assets/
  printed-text.json
  art/
    OP17-042.webp
    ST31-001.png
    card-back.png       # optional: replaces a surface, see art-anchors.md
    ...
```

Folder nesting inside the zip does not matter; files are matched by name. Card
images are named by card number. Images named after a surface in
[art anchors](art-anchors.md), such as `mat-self.jpg` or `card-back.png`,
replace that surface. Anything else is ignored. Recognised image formats:
AVIF, GIF, JPEG, PNG, SVG, WebP.

`printed-text.json`:

```json
{
  "version": 1,
  "source": "where the text was read from, for the reader",
  "cards": {
    "OP17-042": {
      "name": "...",
      "effect": "[On Play] ...",
      "trigger": "[Trigger] ..."
    }
  }
}
```

`effect` and `trigger` are the two printed fields as Bandai's list prints them,
with `"-"` or `""` where a card prints nothing. `name` is informational. Cards
the engine does not know are ignored.

## For contributors

The same file is the repository's printed-text cache,
`packages/cards/printed-text.json`, which is gitignored. `pnpm reference:fetch`
then `pnpm reference:audit` write it from the fetched card list pages, in the
same pass that derives each card's committed `rules` block and stamps its text
hash. Tests that quote printed text load the cache and skip when a checkout has
none. The weekly `Reference text check` workflow fetches the pages, re-runs the
audit, fails if the committed rules no longer match, and runs the suite with the
text on disk.

What may and may not be committed to the repository or published in npm
packages:

- **Fine:** card numbers, stats, colours, types, attributes, names, the derived
  `rules` block, the text hash, the mechanics code, the tests, and a short
  quotation of a clause in a code comment explaining an implementation.
- **Never committed:** printed text as data, any card image, or any artefact
  that contains either. The default `pnpm web:build` (`dist/open-optcg.html`)
  and `get-cards.js` ship without them. The GitHub Pages deploy
  (`.github/workflows/pages.yml`) fetches the cards in CI and serves the WebP
  images as static files beside the page (`--with-art --external-art`) with
  `--with-text` inlined, falling back to the Get cards gate if Bandai cannot be
  reached.

`--with-art` and `--with-text` can also build a self-contained personal copy
that needs no pack at the other end:

```sh
pnpm web:build --with-art --with-text
pnpm web:build --with-art --external-art --with-text
pnpm web:build --with-text=../somewhere/printed-text.json
pnpm web:build --with-art=../somewhere/art
```

Add `--external-art` to copy the images into `dist/art/` and load them on
demand rather than base64-inlining them into the HTML, or
`--external-art=<base-url>` (e.g. `../art`) to reference an existing directory
or CDN without copying.

Both flags search the same two places, because the two download commands write
to two different ones and either is a reasonable thing to have on hand.

Bare, `--with-text` reads whichever pack it finds first:
`packages/cards/printed-text.json`, the gitignored cache the audit writes, or
`open-optcg-assets/printed-text.json`, what `pnpm assets:download` writes by
default. With a path it reads any pack file, or a folder holding one.

Bare, `--with-art` takes the **union** of `local-art/`, what
`pnpm art:download` fills, and `open-optcg-assets/art/`, what
`pnpm assets:download` fills -- `local-art/` winning where both hold a card.
The union rather than the first hit, because the two folders age separately: a
deck imported since your last `art:download --all` has its faces in the newer
one only, and taking just one folder silently draws that deck's Leader as a
blank. With a path it reads one folder, its images and per-set subfolders, and nothing else.

Either flag failing to find anything fails the build and names the commands
that write one, rather than quietly producing an artefact with the thing you
asked for missing.

The build itself never fetches from the network; it only reads what is already
on disk.

Every card record is generated. A card a community deck plays outside the
imported sets is read from Bandai's page in the audit's community pass. The one
exception is the sealed promo Leader, which Bandai lists nowhere and which keeps
a hand-written record.
