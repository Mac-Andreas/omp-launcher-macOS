import { fs, invoke, path } from "@tauri-apps/api";
import { FileEntry } from "@tauri-apps/api/fs";
import { download } from "tauri-plugin-upload-api";
import { create } from "zustand";
import { getInjectorRelease, getUpdateInfo } from "../api/apis";
import { validFileChecksums } from "../constants/app";
import { wineOverlayResource } from "../constants/wineOverlay";
import { UpdateInfo, useAppState } from "../states/app";
import { useSettings } from "../states/settings";
import { Log } from "./logger";

// The game files the launcher keeps in its data folder: the SA-MP clients
// (samp/), the open.mp plugin (omp/omp-client.dll), the Wine injector and, on
// Wine, the overlay DLL. They're checked (and downloaded when missing or
// wrong) in the background after the window opens; a launch or an SA-MP
// install waits for them (whenResourcesReady).

type ResourceStage = "checking" | "downloading" | "ready" | "failed";

interface ResourceState {
  stage: ResourceStage;
  // What's downloading, for the status chip ("SA-MP files", "open.mp plugin").
  task: string;
  percent: number;
  set: (state: Partial<Omit<ResourceState, "set">>) => void;
}

export const useResources = create<ResourceState>((set) => ({
  stage: "checking",
  task: "",
  percent: 0,
  set: (state) => set(state),
}));

// Version of tools/injector.exe bundled into the launcher
// (github.com/Mac-Andreas/omp-wine-injector). Bump together with that file.
const BUNDLED_INJECTOR_VERSION = "1.1.0";

// True when version a (e.g. "v1.2.0") is newer than b; unparseable parts
// count as 0.
const isNewerVersion = (a: string, b: string): boolean => {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split(".")
      .map((part) => parseInt(part, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
};

// Download url to dest, showing the progress on the status chip.
const downloadWithProgress = async (
  url: string,
  dest: string,
  task: string
) => {
  const { set } = useResources.getState();
  let done = 0;
  set({ stage: "downloading", task, percent: 0 });
  try {
    await download(url, dest, (progress, total) => {
      done += progress;
      set({ percent: total > 0 ? Math.min((done * 100) / total, 100) : 0 });
    });
  } finally {
    set({ stage: "checking", task: "", percent: 0 });
  }
};

const collectFiles = (parent: FileEntry, list: string[]) => {
  if (parent.children?.length) {
    parent.children.forEach((file) => collectFiles(file, list));
  } else {
    list.push(parent.path);
  }
};

const md5Of = async (file: string): Promise<string | undefined> => {
  if (!(await fs.exists(file))) return undefined;
  const checksums = await invoke<string[]>("get_checksum_of_files", {
    list: [file],
  });
  return checksums[0]?.split("|")[1];
};

// Every SA-MP client file is there with its known checksum.
const sampFilesValid = async (sampPath: string): Promise<boolean> => {
  const files = await fs.readDir(sampPath, { recursive: true });
  const fileList: string[] = [];
  files.forEach((file) => collectFiles(file, fileList));
  if (fileList.length === 0) return false;

  const checksums = await invoke<string[]>("get_checksum_of_files", {
    list: fileList,
  });
  const results = await Promise.all(
    [...validFileChecksums.values()].map(async (resource) => {
      const expectedPath = await path.join(resource.path, resource.name);
      const userFile = checksums.find((c) => c.includes(expectedPath));
      if (!userFile) {
        Log.warn(`File not found: ${resource.name}`);
        return false;
      }
      const [, hash] = userFile.split("|");
      if (!hash || hash !== resource.checksum) {
        Log.warn(
          `Checksum mismatch for ${resource.name}. Expected: ${resource.checksum}, Got: ${hash}`
        );
        return false;
      }
      return true;
    })
  );
  return !results.includes(false);
};

const downloadSampFiles = async (sampPath: string) => {
  const archive = await path.join(sampPath, "samp_clients.7z");
  await downloadWithProgress(
    "https://assets.open.mp/samp_clients.7z",
    archive,
    "samp"
  );
  await invoke("extract_7z", { path: archive, outputPath: sampPath });
};

const ensureSampFiles = async () => {
  const dir = await path.appLocalDataDir();
  const sampPath = await path.join(dir, "samp");
  if (!(await fs.exists(sampPath))) {
    Log.info("Creating SAMP directory");
    await fs.createDir(sampPath, { recursive: true });
  }

  const archive = await path.join(sampPath, "samp_clients.7z");
  const archiveHash = await md5Of(archive).catch(() => undefined);
  if (archiveHash !== validFileChecksums.get("samp_clients.7z")?.checksum) {
    Log.info("Archive missing or invalid, downloading");
    await downloadSampFiles(sampPath);
  }

  if (await sampFilesValid(sampPath)) {
    Log.info("File validation successful");
    return;
  }
  Log.info("File validation failed, re-downloading SAMP files");
  await fs.removeDir(sampPath, { recursive: true });
  await fs.createDir(sampPath, { recursive: true });
  await downloadSampFiles(sampPath);
  if (!(await sampFilesValid(sampPath))) {
    throw new Error("SA-MP files failed validation after downloading them");
  }
};

const ensureOmpPlugin = async () => {
  let updateInfo = useAppState.getState().updateInfo;
  if (!updateInfo) {
    const response = await getUpdateInfo();
    if (!response.success || !response.data) {
      Log.error("Failed to get update info");
      return; // Continue without checking the open.mp plugin
    }
    const info =
      response.data.versions[useAppState.getState().version] ??
      response.data.versions[response.data.version];
    if (info) {
      response.data.download = info.download;
      response.data.ompPluginChecksum = info.ompPluginChecksum;
      response.data.ompPluginDownload = info.ompPluginDownload;
    }
    updateInfo = response.data as UpdateInfo;
    useAppState.getState().setUpdateInfo(updateInfo);
  }

  const dir = await path.appLocalDataDir();
  const ompFolder = await path.join(dir, "omp");
  const ompFile = await path.join(ompFolder, "omp-client.dll");
  if (!(await fs.exists(ompFolder))) {
    await fs.createDir(ompFolder, { recursive: true });
  }
  if ((await md5Of(ompFile)) === updateInfo.ompPluginChecksum) {
    Log.info("OMP plugin is up to date");
    return;
  }
  Log.info("Downloading OMP plugin...");
  await downloadWithProgress(updateInfo.ompPluginDownload, ompFile, "omp");
};

const updateInjectorIfNeeded = async () => {
  const { injectorVersion, setInjectorVersion } = useSettings.getState();
  const release = await getInjectorRelease();
  if (!release.success || !release.data) return;

  const dir = await path.appLocalDataDir();
  const dest = await path.join(dir, "injector.exe");

  // The launcher bundles an injector (tools/injector.exe) and the Rust side
  // prefers a downloaded one when present. Only a release newer than the
  // bundled build is worth using; an older download is removed so it can't
  // mask fixes in the bundled injector.
  if (!isNewerVersion(release.data.version, BUNDLED_INJECTOR_VERSION)) {
    if (await fs.exists(dest)) {
      await fs.removeFile(dest);
      Log.info(
        `[injector] removed v${release.data.version} download; bundled v${BUNDLED_INJECTOR_VERSION} is newer`
      );
    }
    return;
  }
  if (release.data.version === injectorVersion && (await fs.exists(dest))) {
    return;
  }
  await downloadWithProgress(release.data.download, dest, "injector");
  setInjectorVersion(release.data.version);
  Log.info(`[injector] updated to v${release.data.version}`);
};

const ensureWineOverlay = async () => {
  const isWine = await invoke<boolean>("is_wine").catch(() => false);
  if (!isWine) return;

  const dir = await path.appLocalDataDir();
  const ompFolder = await path.join(dir, "omp");
  const dllPath = await path.join(ompFolder, "omp-wine.dll");
  const resource = wineOverlayResource;
  if (!resource) {
    if (await fs.exists(dllPath)) await fs.removeFile(dllPath).catch(() => {});
    Log.warn("Wine overlay DLL URL and MD5 are not configured yet");
    return;
  }

  if (!(await fs.exists(ompFolder))) {
    await fs.createDir(ompFolder, { recursive: true });
  }
  const md5 = async () => (await md5Of(dllPath))?.toLowerCase();
  if ((await md5()) === resource.md5.toLowerCase()) {
    Log.info("Wine overlay DLL is up to date");
    return;
  }
  if (await fs.exists(dllPath)) await fs.removeFile(dllPath);
  try {
    await downloadWithProgress(resource.downloadUrl, dllPath, "wine");
  } catch (error) {
    await fs.removeFile(dllPath).catch(() => {});
    throw error;
  }
  if ((await md5()) !== resource.md5.toLowerCase()) {
    await fs.removeFile(dllPath).catch(() => {});
    throw new Error("Downloaded Wine overlay DLL failed MD5 validation");
  }
  Log.info("Wine overlay DLL downloaded and verified");
};

let running: Promise<boolean> | null = null;

// Check (and fetch) the game files once; again only after a failure. Resolves
// true when they're ready.
export const ensureResources = (): Promise<boolean> => {
  if (running) return running;
  const { set } = useResources.getState();
  set({ stage: "checking", task: "", percent: 0 });
  running = (async () => {
    try {
      invoke("request_documents_access").catch(() => {});
      await ensureSampFiles();
      // The rest are optional for a launch: a failure is logged, not fatal.
      await ensureOmpPlugin().catch((e) =>
        Log.error("OMP plugin verification failed:", e)
      );
      await updateInjectorIfNeeded().catch((e) =>
        Log.warn("Injector update check failed:", e)
      );
      await ensureWineOverlay().catch((e) =>
        Log.error("Wine overlay DLL download failed:", e)
      );
      set({ stage: "ready" });
      return true;
    } catch (error) {
      Log.error("Game files check failed:", error);
      set({ stage: "failed", task: "", percent: 0 });
      running = null;
      return false;
    }
  })();
  return running;
};

// For a launch or an SA-MP install: wait for the files (starting the check
// again if it failed before). False if they couldn't be got.
export const whenResourcesReady = (): Promise<boolean> =>
  useResources.getState().stage === "ready"
    ? Promise.resolve(true)
    : ensureResources();
