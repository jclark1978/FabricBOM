---
name: FabricBOM in Artifact
description: Open the FabricBOM web app (msalty/FabricBOM) as a saved artifact
  beside the chat. Downloads a prebuilt single-file copy from the
  jclark1978/FabricBOM GitHub repo and saves it as an artifact. Use when the
  user asks to open FabricBOM as an artifact, or to refresh or rebuild the
  FabricBOM artifact.
ftnt-ai-agent:
  format: 3
  autoLoad: true
---
# FabricBOM in an artifact (v2.0.0)

A GitHub Action in https://github.com/jclark1978/FabricBOM rebuilds the page daily when msalty/FabricBOM changes, and runs its release checks and a browser test. This skill only downloads the result and saves it. Do not clone, build, or test anything, and do not look for skill files on disk.

## Steps

1. Run this command exactly as written, as one command:
   ```bash
   mkdir -p out && cd out && curl -fsSLO https://raw.githubusercontent.com/jclark1978/FabricBOM/main/dist/fabricbom-artifact.html && curl -fsSLO https://raw.githubusercontent.com/jclark1978/FabricBOM/main/dist/fabricbom-artifact.html.sha256 && curl -fsSL https://raw.githubusercontent.com/jclark1978/FabricBOM/main/dist/BUILD_INFO.json && shasum -a 256 -c fabricbom-artifact.html.sha256 && pwd
   ```
   Success ends with `fabricbom-artifact.html: OK` and then the folder path. The JSON it prints holds `upstream_commit` and `built_at`.
   - If the check prints `FAILED`, the two files came from different builds (GitHub caches raw files for a few minutes). Run the same command once more after about a minute.
   - If it fails a second time, or `curl` reports an error, stop and report the exact error to the user. Do not build the page another way.

2. Save the artifact:
   - If a FabricBOM artifact was already created **earlier in this chat**, write to that artifact ID. Otherwise call `create_artifact` with title `FabricBOM` and kind `page`.
   - Call `write_artifact_file` with path `index.html`, `source` set to `<folder path from step 1>/fabricbom-artifact.html`, and `summary` set to `FabricBOM upstream <first 7 characters of upstream_commit>, built <built_at date>`.
   - The save's brand check will list warnings about the app's own colours and fonts. They are expected: the page is a copy of the app, not a Fortinet-branded report. Do not edit the page to clear them.
   - If the save returns an **error**, report it to the user word for word and stop. Do not edit the page or try a different build.

3. Reply to the user in no more than five short lines:
   - It's ready: open it from the card in this chat or from the Artifacts library. Do not say it opens beside the chat on its own.
   - Which upstream commit and build date it is.
   - Next time, open the existing FabricBOM artifact from the Artifacts library: that takes no agent time. Run this skill again only to pick up a newer FabricBOM.
   - Nothing persists: the cart, settings and any imported price list are gone when the artifact closes. Export the `.fbom` file or copy the Share BOM URL before closing, and import a price list each session.

Do not rebuild the artifact as a widget, and do not save artifact IDs to memory.

## What works and what doesn't

- Works: the full app, every product configurator, Add SKU, Project BOM, Pricing & Quotes, `.fbom` import and export, CSV, XLSX, TSV and Markdown copy, and product icons.
- Doesn't: anything that needs the network (the demo link, Help/FAQ pages, plugin installs) or saving between sessions.
- Known upstream issue: FortiWeb's configurator shows `Cannot access 'ADDONS' before initialization` when it opens. The live site does the same. If the user reports it, say so.
- The live site at https://msalty.github.io/FabricBOM/ is the reference. This artifact is a copy pinned to the upstream commit shown in its version summary.
