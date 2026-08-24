[简体中文](README.md) | [English](#)

# FreeCAD MCAD Integration — EasyEDA Pro Extension

Real-time collaboration between EasyEDA Pro and FreeCAD for PCB 3D models and 3D enclosures via WebSocket. Supports model export, bidirectional position sync, cross-highlight, delete sync, and 3D enclosure sync.

## Features

| Feature | Description |
| --- | --- |
| 3D Model Export | Transfer PCB STEP models to FreeCAD in chunks, supports large files |
| 3D Enclosure Export | Send 3D enclosure STEP files to FreeCAD (supports ZIP auto-extraction) |
| Download Script | Save the FreeCAD macro script to local with one click |
| PCB Position Sync | Drag a component in EDA → FreeCAD follows, and vice versa |
| Enclosure Auto Sync | Automatically sync 3D enclosure modifications to FreeCAD (one-way) |
| Cross-Highlight | Click a component on one side, the other side auto-focuses |
| Delete Sync | Delete a component in EDA, FreeCAD removes it simultaneously |
| Designator Rename | Mapping auto-updates after renaming |
| Z-Axis Auto Alignment | PCB board center auto-aligned to the upper/lower enclosure junction |
| Import Heartbeat | Continuously sends progress during large file import to prevent timeout |

***

## Requirements

| Item | Requirement |
| --- | --- |
| EasyEDA Pro | ≥ 3.0 |
| FreeCAD | ≥ 1.0 |
| Network | Localhost available |

***

## Installation

### Step 1: Install FreeCAD Macro Script

1. Open **FreeCAD**
2. In the top menu bar, click **Macro** → **Macro Editor** (or press `Alt+F8`)
   ![FreeCAD Macro Editor menu location](images/1.jpg)
3. In the Macro Editor, click **New** (or `Ctrl+N`) to create a new macro
4. Open the file [script/Interactive-with-easyeda.py](https://github.com/easyeda/eext-mcad-integration-with-freecad/blob/main/script/Interactive-with-easyeda.py) from this project, copy and paste all contents into the Macro Editor (the script can also be saved locally via menu **FreeCAD MCAD Integration** → **Download Script**)

![](images/12.jpg)

1. Click **Save** (`Ctrl+S`), name the macro, and save it to the default macro directory
2. Click **Run or double-click to run** (green triangle button, or `Ctrl+F5`) to execute the script
   ![Operation flow](images/2.jpg)
3. **Verify successful startup**: Click **View** → **Panels** → check **Report View**, you should see the following in the bottom Report View:

```
Checking websockets library...
websockets library installed
Initializing WebSocket server 0.0.0.0:8766
WebSocket server started successfully!
Address: ws://localhost:8766
FreeCAD environment detected, server started
Registered main thread timer (100ms message queue polling)
Registered position listener timer (500ms position+selection+delete polling)
Waiting for client connection...
```

> **Tip:** The script automatically detects and installs the `websockets` Python library. The first run may take a few seconds to install dependencies. If automatic installation fails, see the FAQ below.

### Step 2: Install EDA Extension

1. Open **EasyEDA Pro**
2. After installation, find **FreeCAD MCAD Integration** in the extension list and confirm it is enabled
   **Enable External Interaction permission**: Click **Extensions** → **Extension Settings** → Enable **External Interaction** permission (required for WebSocket communication)
   ![](images/4.jpg)

## Usage Guide

### 1. Export 3D Model to FreeCAD

Ensure the FreeCAD macro script is running, then in EDA:

1. Open a PCB design file, enter the **PCB Editor**
2. In the top menu, click **FreeCAD MCAD Integration** → **Export 3D to FreeCAD**

![Menu click location](images/3.jpg)

1. On first use, it will automatically connect to the FreeCAD server. You'll see the prompt "Connecting to FreeCAD server..."

![Connection prompt](images/5.jpg)

2. After connection is established, it automatically fetches the STEP file and uploads it in chunks. You'll see "PCB STEP file fetched successfully"

3. After upload completes, FreeCAD begins import. EDA shows "Importing STEP file to FreeCAD..."

![In progress](images/11.jpg)

4. Import complete, EDA shows "PCB import completed". The 3D model appears in FreeCAD

![Successfully imported 3D model in FreeCAD](images/6.jpg)

> **Note:** Large files (many components, complex 3D models) may take several minutes to import. During import, the FreeCAD interface will be unresponsive — this is normal. The background heartbeat keeps the connection alive and will not disconnect.

### 2. Export 3D Enclosure to FreeCAD

> **Prerequisite:** You must first complete [PCB 3D model export](#1-export-3d-model-to-freecad) before importing the enclosure. Z-axis auto-alignment relies on the imported PCB bare board as a reference. If no PCB model exists in the document, alignment cannot be performed.

1. Draw 3D enclosure primitives (upper/lower shell outlines, etc.) in the PCB Editor
2. Click menu **FreeCAD MCAD Integration** → **Export 3D Enclosure to FreeCAD**
3. The enclosure STEP file is sent to FreeCAD and imported into the same document as the PCB![](images/14.jpg)
4. After import, Z-axis auto-alignment is performed automatically: using the PCB bare board center as reference, the enclosure Z-axis position is adjusted so the PCB board is centered at the upper/lower enclosure junction


![](images/15.jpg)
### 3. Enable PCB Sync

After exporting the PCB model, you can enable PCB sync for real-time bidirectional component position sync:

1. Click menu **FreeCAD MCAD Integration** → **Enable PCB Sync**
2. EDA automatically maps component designators to FreeCAD 3D objects (three-round matching: exact match → regex match → position match)
3. After mapping succeeds, you'll see "PCB sync started"

Now you can:

- **Drag a component in EDA** → The 3D model in FreeCAD moves in real time
- **Drag an object in FreeCAD** → The component in EDA moves simultaneously
- **Click a component in EDA** → FreeCAD auto-selects and focuses
- **Click an object in FreeCAD** → EDA auto-navigates to the corresponding component

![Bidirectional sync effect](images/9.jpg)

### 4. Enable Enclosure Sync

After enabling enclosure sync, modifications to the 3D enclosure in EasyEDA Pro will automatically sync to FreeCAD:

1. Click menu **FreeCAD MCAD Integration** → **Enable Enclosure Sync**
2. On first enable, the current enclosure is synced immediately
3. After that, modifying enclosure primitives triggers automatic sync after 1s of no new changes

> **Note:** Enclosure sync is one-way (EasyEDA Pro → FreeCAD). Reverse sync from FreeCAD to EasyEDA Pro is not supported. The design purpose is to sync the enclosure to FreeCAD for more detailed enclosure machining (such as hole refinement, assembly feature addition, wall thickness adjustment, etc.).

### 5. Stop Sync

- Click **FreeCAD MCAD Integration** → **Stop PCB Sync** to stop PCB position sync
- Click **FreeCAD MCAD Integration** → **Stop Enclosure Sync** to stop enclosure auto sync
- Both syncs can be enabled/stopped independently without affecting each other

### 6. Connection Management

| Menu Option | Function |
| --- | --- |
| Export 3D to FreeCAD | Auto-connect + chunked upload + import |
| Export 3D Enclosure to FreeCAD | Send 3D enclosure STEP file + Z-axis auto-alignment |
| Enable PCB Sync | Start real-time bidirectional component position sync |
| Stop PCB Sync | Stop PCB position sync |
| Enable Enclosure Sync | Start 3D enclosure modification auto sync (one-way) |
| Stop Enclosure Sync | Stop enclosure auto sync |
| Connect to FreeCAD | Manually establish WebSocket connection |
| Disconnect from FreeCAD | Disconnect (menu provided by EDA extension framework) |
| Check FreeCAD Connection | View current connection status |

![](images/13.jpg)

***

## Known Limitations

### 1. Enclosure Sync Loading Progress Bar

**Symptom:** Each time the 3D enclosure is modified and synced to FreeCAD, EasyEDA Pro displays a loading progress bar.

**Cause:** The EasyEDA Pro `get3DShellFile` API regenerates the complete STEP file on the server each time it is called, which triggers the loading indicator. This is inherent API behavior and cannot be suppressed by the extension.

**Difference from PCB Sync:** PCB sync only generates the STEP file on first export; subsequent position syncs only send lightweight coordinate update messages (tens of bytes) that do not trigger the loading progress bar. Enclosure sync involves geometric shape changes, so the STEP file must be regenerated each time.

### 2. Enclosure Sync is One-Way

**Symptom:** Enclosure sync only supports EasyEDA Pro → FreeCAD direction. Reverse sync from FreeCAD to EasyEDA Pro is not supported.

**Design Purpose:** The goal of enclosure sync is to transfer enclosure models designed in EasyEDA Pro to FreeCAD for more detailed enclosure machining (such as hole refinement, assembly feature addition, wall thickness adjustment, and other mechanical design operations). These operations typically do not need to be synced back to ECAD.

### 3. Enclosure Sync Debounce and Throttle

- After modifying the enclosure, wait 1s with no new changes before sync is triggered (debounce)
- Minimum 3 seconds between syncs (throttle), preventing sync storms from high-frequency modifications
- If the enclosure is modified again during sync, it will automatically retry after the current sync completes

***

## Technical Details

| Item | Description |
| --- | --- |
| Protocol | WebSocket (JSON), address `ws://localhost:8766` |
| File Format | STEP (.step) |
| File Transfer | 512KB chunked Base64 encoding, supports large files |
| Threading | FreeCAD main thread (QTimer) + WebSocket async thread + message queue |
| Import Heartbeat | Background heartbeat thread sends progress every 2 seconds to prevent timeout during large file import |
| Enclosure Sync | Event-driven (onPcbPrimitiveChange), 1s debounce + 3s throttle |
| Change Detection | File size + first 1KB content fingerprint dual detection, skips unchanged content |

***

## FAQ

### Failed to connect to FreeCAD

Check in order:

1. **Is FreeCAD running** and the macro script executed
2. **Is port 8766 occupied** — If FreeCAD was not closed properly last time, the port may be lingering. Close all FreeCAD processes and retry
3. **External Interaction permission** — Is External Interaction enabled in EDA extension settings
4. **Firewall** — Check if Windows Firewall is blocking port 8766

### websockets library auto-installation failed

Install manually:

```shell
Command example
"<FreeCAD installation directory>/bin/python.exe" -m pip install websockets==13.1

Windows example
"C:\Program Files\FreeCAD 1.1.1\bin\python.exe" -m pip install websockets==13.1

macOS example
"/Applications/FreeCAD.app/Contents/Resources/bin/python3" -m pip install websockets==13.1
```

### FreeCAD freezes during large file import

This is normal. FreeCAD's STEP parsing uses the OpenCASCADE kernel, which is single-threaded. A PCB with 80 components typically takes several minutes. During import:

- FreeCAD interface will be unresponsive
- EDA will receive `import_progress` heartbeat messages (visible in console)
- FreeCAD automatically recovers after import completes

**Performance tip:** Higher single-core CPU performance means faster import; sufficient memory avoids disk swapping.

### FreeCAD Report View shows errors after import

Click **View** → **Panels** → **Report View** to open the log panel and check detailed error messages. Common issues:

- STEP file incomplete → Re-export
- FreeCAD version too old → Upgrade to 1.0 or above

### Multiple instances cause sync issues

Opening multiple instances of EasyEDA Pro and FreeCAD and switching between them can cause sync misalignment.

- Currently only one-to-one connections are supported. Multiple PCBs or multiple FreeCAD documents will cause data mixing. Do not open multiple PCBs and enable sync simultaneously.

### Bidirectional interaction position out of sync

1. Confirm you have **exported the model first**, then enabled bidirectional interaction
2. Check the mapping log in FreeCAD's Report View to confirm the number of matched components
3. If the match count is 0, the designator format may be non-standard. Try checking the object Label in FreeCAD

***

## Project Structure

```
pcb-export-to-freeCad/
├── src/
│   └── index.ts                         # EDA extension main logic (TypeScript)
├── script/
│   ├── Interactive-with-easyeda.py      # FreeCAD WebSocket server (Python macro)
│   └── eda_api_reference.md             # EDA extension API reference manual
├── config/
│   ├── esbuild.common.ts                # Build config
│   └── esbuild.prod.ts
├── build/
│   ├── packaged.ts                      # Packaging script
│   └── dist/
│       └── mcad-integration-with-freecad_v1.0.0.eext  # Release package
├── locales/
│   ├── zh-Hans.json                     # Chinese translation
│   └── en.json                          # English translation
├── images/
│   └── logo.png                         # Extension icon
├── extension.json                       # Extension manifest
├── package.json
└── tsconfig.json
```
