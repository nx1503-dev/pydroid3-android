import JSZip from 'jszip';

export const DEFAULT_APK_WORKFLOW_YML = `name: Build Android APK (Pydroid 3 Web)

on:
  push:
    branches: [ main, master ]
  pull_request:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build-apk:
    name: Build Pydroid 3 Android APK
    runs-on: ubuntu-latest
    env:
      ANDROID_HOME: /usr/local/lib/android/sdk
      ANDROID_SDK_ROOT: /usr/local/lib/android/sdk

    steps:
      - name: 📥 Checkout repository
        uses: actions/checkout@v4

      - name: 🟢 Setup Node.js 22 (Required by Capacitor CLI)
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: ☕ Setup Java Development Kit (JDK 21 - Required by Capacitor 8)
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '21'

      - name: 📋 Accept Android SDK Licenses & Prepare Android SDK
        run: |
          mkdir -p "$ANDROID_HOME/licenses" || true
          echo -e "\\n24333f8a63b6825ea9c5514f83c2829b004d1fee\\nd56f5187479451eabf01fb78af6dfcb131a6481e" > "$ANDROID_HOME/licenses/android-sdk-license"
          echo -e "\\n84831b9409646a918e30573bab4c9c91346d8abd\\n504667f4c0de7af1a06de9f4b1727b816f454d0d" > "$ANDROID_HOME/licenses/android-sdk-preview-license" || true
          yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses 2>/dev/null || true
          yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platforms;android-36" "platforms;android-35" "build-tools;36.0.0" "build-tools;35.0.0" 2>/dev/null || true

      - name: 📦 Install Node dependencies
        run: |
          npm install --legacy-peer-deps

      - name: 🏗️ Build Web Assets (Vite)
        run: |
          npm run build

      - name: 📱 Sync Capacitor Android Project
        run: |
          npx cap sync android

      - name: 🔑 Set gradlew execution permissions
        run: |
          chmod +x android/gradlew || true

      - name: 🔨 Build Android Debug APK
        run: |
          set -o pipefail
          cd android
          chmod +x ./gradlew || true
          ./gradlew assembleDebug --no-daemon --console=plain --stacktrace 2>&1 | tee build.log

      - name: 📋 Verify and Prepare APK Artifact
        run: |
          mkdir -p output-apk
          echo "Scanning for built APKs in android directory..."
          find android -name "*.apk" -print
          APK_FILE=$(find android -name "*.apk" | head -n 1)
          if [ -z "$APK_FILE" ]; then
            echo "❌ ERROR: No APK was found in android directory"
            if [ -f android/build.log ]; then
              echo "=== GRADLE BUILD LOG (TAIL) ==="
              tail -n 120 android/build.log
            fi
            exit 1
          fi
          echo "Found APK at: $APK_FILE"
          cp -v "$APK_FILE" output-apk/Pydroid3-Web.apk
          ls -lh output-apk/

      - name: 🚀 Upload APK Artifact (Downloadable from GitHub Actions)
        uses: actions/upload-artifact@v4
        with:
          name: Pydroid3-Web-Android-APK
          path: output-apk/Pydroid3-Web.apk
          retention-days: 30
`;

export interface ParsedZipFileEntry {
  path: string;
  executable: boolean;
  readBytes: () => Promise<Uint8Array>;
  sizeHint: number;
}

export interface ParsedProjectZipSummary {
  fileName: string;
  zipSizeBytes: number;
  entries: ParsedZipFileEntry[];
  skippedCount: number;
  unwrappedRootFolder: string | null;
  hasPackageJson: boolean;
  hasAndroidDir: boolean;
  hasWorkflowFile: boolean;
  hasSrcDir: boolean;
}

export interface GitHubZipPushProgress {
  phase: 'auth' | 'repo' | 'hashing' | 'uploading' | 'tree' | 'commit' | 'done';
  current: number;
  total: number;
  reusedCount: number;
  message: string;
}

export interface GitHubZipPushResult {
  ok: boolean;
  owner: string;
  repoName: string;
  branch: string;
  repoUrl: string;
  actionsUrl: string;
  uploadedCount: number;
  reusedCount: number;
  totalFiles: number;
  message: string;
}

const MAX_ZIP_FILE_SIZE_BYTES = 95 * 1024 * 1024; // 95 MB
const MAX_ZIP_ENTRIES = 4500;
const MAX_SINGLE_BLOB_BYTES = 45 * 1024 * 1024; // 45 MB (GitHub blob API limit safeguard)

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  '.pydroid_packages',
  'tmp',
  'dist',
  '.idea',
  '.gradle',
  '.aistudio',
  '__macosx',
  'output-apk',
]);

const IGNORED_EXACT_PATHS = new Set([
  'server.js',
  '.ds_store',
]);

export function sanitizeGitHubToken(raw: string): string {
  let clean = (raw || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  clean = clean.replace(/^['"]+|['"]+$/g, '').trim();
  clean = clean.replace(/^(authorization:\s*)?(bearer|token)\s+/i, '').trim();
  return clean;
}

export function sanitizeGitHubRepoName(raw: string): string {
  const trimmed = (raw || '').trim() || 'pydroid3-android';
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '') || 'pydroid3-android';
}

export function sanitizeZipEntryPath(rawPath: string): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  if (rawPath.includes('\0')) return null;

  let normalized = rawPath.replace(/\\/g, '/').trim();
  normalized = normalized.replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized) return null;

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return null;
    }
    if (/[\x00-\x1f]/.test(seg)) {
      return null;
    }
  }
  return segments.join('/');
}

export function shouldSkipProjectZipPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const segments = lower.split('/');
  const fileName = segments[segments.length - 1] || '';

  if (IGNORED_EXACT_PATHS.has(lower) || fileName === '.ds_store' || fileName === 'thumbs.db') {
    return true;
  }
  if (
    fileName.endsWith('.pyc') ||
    fileName.endsWith('.log') ||
    fileName.includes('pydroid3-android-source.zip_')
  ) {
    return true;
  }

  for (let i = 0; i < segments.length - 1; i++) {
    if (IGNORED_PATH_SEGMENTS.has(segments[i])) {
      return true;
    }
  }

  // Also skip Gradle/Android build outputs anywhere under android/ or root build/
  if (
    lower.startsWith('build/') ||
    lower.startsWith('android/build/') ||
    lower.startsWith('android/app/build/') ||
    lower.startsWith('android/.gradle/')
  ) {
    return true;
  }

  return false;
}

function isExecutableEntry(path: string, unixPermissions: number | null): boolean {
  const lower = path.toLowerCase();
  if (
    lower === 'android/gradlew' ||
    lower === 'gradlew' ||
    lower.endsWith('/gradlew') ||
    lower.endsWith('.sh')
  ) {
    return true;
  }
  if (typeof unixPermissions === 'number' && unixPermissions > 0) {
    // Check user execute bit (0o100) in POSIX file mode
    const posixMode = (unixPermissions >>> 16) & 0xffff;
    if ((posixMode & 0o100) !== 0) {
      return true;
    }
  }
  return false;
}

export async function parseProjectZipFile(
  file: File,
  options?: { skipJunkDirs?: boolean }
): Promise<ParsedProjectZipSummary> {
  if (!file) {
    throw new Error('Vui lòng chọn tệp .zip từ bộ nhớ máy.');
  }
  if (file.size <= 0) {
    throw new Error('Tệp được chọn đang trống (0 byte).');
  }
  if (file.size > MAX_ZIP_FILE_SIZE_BYTES) {
    throw new Error(
      `Tệp ZIP quá lớn (${(file.size / (1024 * 1024)).toFixed(1)} MB). Giới hạn tối đa là 95 MB.`
    );
  }

  const headerSlice = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const hasPkSignature = headerSlice.length >= 2 && headerSlice[0] === 0x50 && headerSlice[1] === 0x4b;
  if (!hasPkSignature && !file.name.toLowerCase().endsWith('.zip')) {
    throw new Error('Tệp vừa chọn không phải định dạng .zip hợp lệ (thiếu chữ ký ZIP PK).');
  }

  const buffer = await file.arrayBuffer();
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new Error('Không thể giải nén tệp .zip. Tệp có thể bị hỏng hoặc đặt mật khẩu.');
  }

  const rawFiles: Array<{ path: string; obj: JSZip.JSZipObject }> = [];
  zip.forEach((relativePath, zipEntry) => {
    if (zipEntry.dir) return;
    const clean = sanitizeZipEntryPath(relativePath);
    if (!clean) return;
    rawFiles.push({ path: clean, obj: zipEntry });
  });

  if (rawFiles.length === 0) {
    throw new Error('Tệp .zip không chứa tệp mã nguồn nào.');
  }

  // Detect single top-level wrapper folder (e.g. "pydroid3-android-main/package.json")
  let unwrappedRootFolder: string | null = null;
  const firstSegments = new Set<string>();
  let allInsideFolder = true;
  for (const item of rawFiles) {
    const slashIdx = item.path.indexOf('/');
    if (slashIdx <= 0) {
      allInsideFolder = false;
      break;
    }
    firstSegments.add(item.path.slice(0, slashIdx));
    if (firstSegments.size > 1) {
      allInsideFolder = false;
      break;
    }
  }

  if (allInsideFolder && firstSegments.size === 1) {
    const candidateRoot = Array.from(firstSegments)[0];
    // Only unwrap if it looks like a container folder (don't unwrap if the only folder is "src" or "android")
    const reservedProjectFolders = new Set(['src', 'android', 'public', '.github', 'app']);
    if (!reservedProjectFolders.has(candidateRoot.toLowerCase())) {
      unwrappedRootFolder = candidateRoot;
    }
  }

  const skipJunk = options?.skipJunkDirs !== false;
  const entries: ParsedZipFileEntry[] = [];
  let skippedCount = 0;

  for (const item of rawFiles) {
    let relPath = item.path;
    if (unwrappedRootFolder && relPath.startsWith(`${unwrappedRootFolder}/`)) {
      relPath = relPath.slice(unwrappedRootFolder.length + 1);
    }
    if (!relPath) continue;

    if (skipJunk && shouldSkipProjectZipPath(relPath)) {
      skippedCount++;
      continue;
    }

    if (entries.length >= MAX_ZIP_ENTRIES) {
      throw new Error(
        `Tệp ZIP chứa quá nhiều tệp (>${MAX_ZIP_ENTRIES} tệp). Hãy bật "Tự bỏ qua thư mục rác" hoặc nén gọn mã nguồn.`
      );
    }

    const unixPerms =
      typeof (item.obj as any).unixPermissions === 'number'
        ? (item.obj as any).unixPermissions
        : null;
    const uncompressedSize =
      typeof (item.obj as any)._data?.uncompressedSize === 'number'
        ? (item.obj as any)._data.uncompressedSize
        : 0;

    entries.push({
      path: relPath,
      executable: isExecutableEntry(relPath, unixPerms),
      sizeHint: uncompressedSize,
      readBytes: () => item.obj.async('uint8array'),
    });
  }

  if (entries.length === 0) {
    throw new Error('Không còn tệp hợp lệ nào sau khi lọc thư mục rác (node_modules, build, .git...).');
  }

  let hasPackageJson = false;
  let hasAndroidDir = false;
  let hasWorkflowFile = false;
  let hasSrcDir = false;

  for (const e of entries) {
    const lower = e.path.toLowerCase();
    if (lower === 'package.json') hasPackageJson = true;
    if (lower.startsWith('android/')) hasAndroidDir = true;
    if (lower.startsWith('.github/workflows/') && (lower.endsWith('.yml') || lower.endsWith('.yaml'))) {
      hasWorkflowFile = true;
    }
    if (lower.startsWith('src/')) hasSrcDir = true;
  }

  return {
    fileName: file.name,
    zipSizeBytes: file.size,
    entries,
    skippedCount,
    unwrappedRootFolder,
    hasPackageJson,
    hasAndroidDir,
    hasWorkflowFile,
    hasSrcDir,
  };
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 8192;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode.apply(null, Array.from(sub)));
  }
  return btoa(parts.join(''));
}

function utf8ToBase64(text: string): string {
  return uint8ArrayToBase64(new TextEncoder().encode(text));
}

async function computeGitBlobSha1(bytes: Uint8Array): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const header = new TextEncoder().encode(`blob ${bytes.byteLength}\0`);
    const combined = new Uint8Array(header.byteLength + bytes.byteLength);
    combined.set(header, 0);
    combined.set(bytes, header.byteLength);
    const digest = await crypto.subtle.digest('SHA-1', combined);
    const hashBytes = new Uint8Array(digest);
    return Array.from(hashBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

async function githubFetchJson(
  url: string,
  token: string,
  init?: RequestInit,
  retries: number = 2
): Promise<{ status: number; ok: boolean; headers: Headers; data: any }> {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.v3+json',
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...(init?.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 700 * attempt));
        continue;
      }
      return { status: res.status, ok: res.ok, headers: res.headers, data };
    } catch (err) {
      if (attempt < retries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 700 * attempt));
        continue;
      }
      throw err;
    }
  }
}

export async function pushParsedZipToGitHub(params: {
  token: string;
  repoName: string;
  branch?: string;
  commitMessage?: string;
  parsedZip: ParsedProjectZipSummary;
  injectDefaultApkWorkflow?: boolean;
  replaceAllFiles?: boolean;
  onProgress?: (progress: GitHubZipPushProgress) => void;
}): Promise<GitHubZipPushResult> {
  const cleanToken = sanitizeGitHubToken(params.token);
  if (!cleanToken || cleanToken.length < 20 || /\s/.test(cleanToken)) {
    throw new Error(
      'Mã GitHub Token không hợp lệ hoặc chứa khoảng trắng. Vui lòng dán token bắt đầu bằng ghp_... hoặc github_pat_...'
    );
  }

  const cleanRepoName = sanitizeGitHubRepoName(params.repoName);
  const targetBranch = (params.branch || 'main').trim().replace(/[^a-zA-Z0-9._/-]/g, '-') || 'main';
  const commitMsg =
    (params.commitMessage || '').trim() || 'Upload source from ZIP via Pydroid 3 APK';

  const report = (p: GitHubZipPushProgress) => {
    if (params.onProgress) params.onProgress(p);
  };

  // Prepare final entry list (optionally adding default APK workflow if missing)
  const finalEntries: Array<{
    path: string;
    executable: boolean;
    readBytes: () => Promise<Uint8Array>;
  }> = [...params.parsedZip.entries];

  const hasWorkflowAlready = finalEntries.some((e) =>
    e.path.toLowerCase().startsWith('.github/workflows/')
  );
  if (params.injectDefaultApkWorkflow && !hasWorkflowAlready) {
    const workflowBytes = new TextEncoder().encode(DEFAULT_APK_WORKFLOW_YML);
    finalEntries.push({
      path: '.github/workflows/build-apk.yml',
      executable: false,
      readBytes: async () => workflowBytes,
    });
  }

  const pushesWorkflowFile = finalEntries.some((e) =>
    e.path.toLowerCase().startsWith('.github/workflows/')
  );

  // 1. Validate user & token scopes
  report({
    phase: 'auth',
    current: 0,
    total: finalEntries.length,
    reusedCount: 0,
    message: 'Đang xác thực GitHub Token...',
  });

  const userRes = await githubFetchJson('https://api.github.com/user', cleanToken);
  if (!userRes.ok) {
    const errMsg = userRes.data?.message || '';
    if (userRes.status === 401) {
      throw new Error(
        `Mã GitHub Token không chính xác hoặc đã hết hạn (${errMsg || 'Bad credentials'}).`
      );
    }
    throw new Error(`GitHub từ chối xác thực (HTTP ${userRes.status}): ${errMsg}`);
  }

  const scopesHeader = userRes.headers.get('x-oauth-scopes');
  if (scopesHeader !== null) {
    const scopes = scopesHeader.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const hasRepo = scopes.includes('repo') || scopes.includes('public_repo');
    if (scopes.length > 0 && !hasRepo) {
      throw new Error(
        `Token của bạn thiếu quyền "repo" (hiện có: ${scopes.join(', ')}). Hãy tạo token có chọn repo + workflow.`
      );
    }
    if (pushesWorkflowFile && scopes.length > 0 && !scopes.includes('workflow')) {
      throw new Error(
        'Tệp ZIP có chứa thư mục .github/workflows/ nên Token GitHub bắt buộc phải tích thêm quyền "workflow". Hãy bấm "Lấy Token (đã chọn repo + workflow)" rồi dán lại!'
      );
    }
  }

  const owner = String(userRes.data?.login || '').trim();
  if (!owner) {
    throw new Error('Không lấy được tên tài khoản GitHub từ Token.');
  }

  // 2. Check or create repository
  report({
    phase: 'repo',
    current: 0,
    total: finalEntries.length,
    reusedCount: 0,
    message: `Đang kiểm tra repository ${owner}/${cleanRepoName}...`,
  });

  let repoInfo = await githubFetchJson(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepoName)}`,
    cleanToken
  );

  let justCreatedRepo = false;
  if (repoInfo.status === 404) {
    const createRes = await githubFetchJson('https://api.github.com/user/repos', cleanToken, {
      method: 'POST',
      body: JSON.stringify({
        name: cleanRepoName,
        description: 'Pydroid 3 Web IDE - Android APK build via GitHub Actions',
        private: false,
        auto_init: true,
      }),
    });
    if (!createRes.ok) {
      throw new Error(
        createRes.data?.message || 'Không thể tạo repository mới trên GitHub. Vui lòng kiểm tra quyền Token.'
      );
    }
    repoInfo = createRes;
    justCreatedRepo = true;
    await new Promise((r) => setTimeout(r, 900));
  } else if (!repoInfo.ok) {
    throw new Error(
      repoInfo.data?.message || `Không thể truy cập repository ${owner}/${cleanRepoName}.`
    );
  }

  const defaultBranch = String(repoInfo.data?.default_branch || 'main');
  const repoBaseUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(cleanRepoName)}`;

  // 3. Ensure repository Git DB is initialized and inspect parent commit/tree
  let parentCommitSha: string | null = null;
  let baseTreeSha: string | null = null;
  let branchExists = false;

  let refRes = await githubFetchJson(`${repoBaseUrl}/git/ref/heads/${encodeURIComponent(targetBranch)}`, cleanToken);
  if (refRes.ok && refRes.data?.object?.sha) {
    parentCommitSha = refRes.data.object.sha;
    branchExists = true;
  } else {
    // Try repo default branch if different
    if (defaultBranch !== targetBranch) {
      const defRefRes = await githubFetchJson(
        `${repoBaseUrl}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
        cleanToken
      );
      if (defRefRes.ok && defRefRes.data?.object?.sha) {
        parentCommitSha = defRefRes.data.object.sha;
      }
    }

    // If repository is completely empty (e.g., created with auto_init: false previously)
    if (!parentCommitSha && (refRes.status === 409 || refRes.status === 404 || justCreatedRepo)) {
      report({
        phase: 'repo',
        current: 0,
        total: finalEntries.length,
        reusedCount: 0,
        message: 'Đang khởi tạo nhánh gốc trên GitHub...',
      });
      const initRes = await githubFetchJson(`${repoBaseUrl}/contents/README.md`, cleanToken, {
        method: 'PUT',
        body: JSON.stringify({
          message: 'Initialize repository',
          content: utf8ToBase64(`# ${cleanRepoName}\n`),
          branch: targetBranch,
        }),
      });
      if (initRes.ok && initRes.data?.commit?.sha) {
        parentCommitSha = initRes.data.commit.sha;
        branchExists = true;
      } else {
        const retryRef = await githubFetchJson(
          `${repoBaseUrl}/git/ref/heads/${encodeURIComponent(targetBranch)}`,
          cleanToken
        );
        if (retryRef.ok && retryRef.data?.object?.sha) {
          parentCommitSha = retryRef.data.object.sha;
          branchExists = true;
        }
      }
    }
  }

  // Fetch existing remote blobs map so unchanged files don't need to be re-uploaded
  const existingShaSet = new Set<string>();
  if (parentCommitSha) {
    const commitRes = await githubFetchJson(`${repoBaseUrl}/git/commits/${parentCommitSha}`, cleanToken);
    if (commitRes.ok && commitRes.data?.tree?.sha) {
      baseTreeSha = commitRes.data.tree.sha;
      const treeRes = await githubFetchJson(
        `${repoBaseUrl}/git/trees/${baseTreeSha}?recursive=1`,
        cleanToken
      );
      if (treeRes.ok && Array.isArray(treeRes.data?.tree)) {
        for (const node of treeRes.data.tree) {
          if (node.type === 'blob' && node.sha) {
            existingShaSet.add(node.sha);
          }
        }
      }
    }
  }

  // 4. Upload blobs (reusing identical SHA-1 blobs that already exist on GitHub)
  const treeItems: Array<{
    path: string;
    mode: '100644' | '100755';
    type: 'blob';
    sha: string;
  }> = new Array(finalEntries.length);

  let completedCount = 0;
  let reusedCount = 0;
  let uploadedCount = 0;
  let nextIndex = 0;
  const CONCURRENCY = 4;

  const worker = async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= finalEntries.length) break;

      const entry = finalEntries[idx];
      const bytes = await entry.readBytes();
      if (bytes.byteLength > MAX_SINGLE_BLOB_BYTES) {
        throw new Error(
          `Tệp "${entry.path}" vượt quá giới hạn 45 MB (${(bytes.byteLength / (1024 * 1024)).toFixed(1)} MB).`
        );
      }

      const mode: '100644' | '100755' = entry.executable ? '100755' : '100644';
      let blobSha: string | null = null;

      if (existingShaSet.size > 0) {
        const localSha1 = await computeGitBlobSha1(bytes);
        if (localSha1 && existingShaSet.has(localSha1)) {
          blobSha = localSha1;
          reusedCount++;
        }
      }

      if (!blobSha) {
        const b64 = uint8ArrayToBase64(bytes);
        const blobRes = await githubFetchJson(`${repoBaseUrl}/git/blobs`, cleanToken, {
          method: 'POST',
          body: JSON.stringify({
            content: b64,
            encoding: 'base64',
          }),
        });
        if (!blobRes.ok || !blobRes.data?.sha) {
          const detail = blobRes.data?.message || `HTTP ${blobRes.status}`;
          throw new Error(`Không thể tải tệp "${entry.path}" lên GitHub: ${detail}`);
        }
        blobSha = blobRes.data.sha;
        uploadedCount++;
      }

      treeItems[idx] = {
        path: entry.path,
        mode,
        type: 'blob',
        sha: blobSha!,
      };

      completedCount++;
      report({
        phase: 'uploading',
        current: completedCount,
        total: finalEntries.length,
        reusedCount,
        message: `Đang chuẩn bị & tải tệp (${completedCount}/${finalEntries.length}): ${entry.path}`,
      });
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, finalEntries.length) }, () => worker()));

  // 5. Create Git Tree
  report({
    phase: 'tree',
    current: finalEntries.length,
    total: finalEntries.length,
    reusedCount,
    message: 'Đang đóng gói cây thư mục Git Tree...',
  });

  const treePayload: Record<string, any> = { tree: treeItems };
  if (params.replaceAllFiles === false && baseTreeSha) {
    treePayload.base_tree = baseTreeSha;
  }

  const createTreeRes = await githubFetchJson(`${repoBaseUrl}/git/trees`, cleanToken, {
    method: 'POST',
    body: JSON.stringify(treePayload),
  });
  if (!createTreeRes.ok || !createTreeRes.data?.sha) {
    throw new Error(
      `Không thể tạo Git Tree trên GitHub: ${createTreeRes.data?.message || `HTTP ${createTreeRes.status}`}`
    );
  }

  // 6. Create Git Commit
  report({
    phase: 'commit',
    current: finalEntries.length,
    total: finalEntries.length,
    reusedCount,
    message: 'Đang tạo Commit & cập nhật nhánh...',
  });

  const commitPayload: Record<string, any> = {
    message: commitMsg,
    tree: createTreeRes.data.sha,
  };
  if (parentCommitSha) {
    commitPayload.parents = [parentCommitSha];
  }

  const createCommitRes = await githubFetchJson(`${repoBaseUrl}/git/commits`, cleanToken, {
    method: 'POST',
    body: JSON.stringify(commitPayload),
  });
  if (!createCommitRes.ok || !createCommitRes.data?.sha) {
    throw new Error(
      `Không thể tạo Commit trên GitHub: ${createCommitRes.data?.message || `HTTP ${createCommitRes.status}`}`
    );
  }

  const newCommitSha = createCommitRes.data.sha;

  // 7. Update or create branch ref
  if (branchExists) {
    const patchRefRes = await githubFetchJson(
      `${repoBaseUrl}/git/refs/heads/${encodeURIComponent(targetBranch)}`,
      cleanToken,
      {
        method: 'PATCH',
        body: JSON.stringify({
          sha: newCommitSha,
          force: true,
        }),
      }
    );
    if (!patchRefRes.ok) {
      const msg = patchRefRes.data?.message || '';
      if (msg.toLowerCase().includes('workflow')) {
        throw new Error(
          'GitHub từ chối vì Token của bạn thiếu quyền "workflow". Hãy tạo lại Token có cả quyền repo + workflow.'
        );
      }
      throw new Error(`Không thể cập nhật nhánh ${targetBranch}: ${msg || `HTTP ${patchRefRes.status}`}`);
    }
  } else {
    const createRefRes = await githubFetchJson(`${repoBaseUrl}/git/refs`, cleanToken, {
      method: 'POST',
      body: JSON.stringify({
        ref: `refs/heads/${targetBranch}`,
        sha: newCommitSha,
      }),
    });
    if (!createRefRes.ok) {
      const msg = createRefRes.data?.message || '';
      if (msg.toLowerCase().includes('workflow')) {
        throw new Error(
          'GitHub từ chối vì Token của bạn thiếu quyền "workflow". Hãy tạo lại Token có cả quyền repo + workflow.'
        );
      }
      throw new Error(`Không thể tạo nhánh ${targetBranch}: ${msg || `HTTP ${createRefRes.status}`}`);
    }
  }

  report({
    phase: 'done',
    current: finalEntries.length,
    total: finalEntries.length,
    reusedCount,
    message: 'Hoàn tất đẩy mã nguồn lên GitHub!',
  });

  const repoUrl = `https://github.com/${owner}/${cleanRepoName}`;
  const actionsUrl = `${repoUrl}/actions`;

  return {
    ok: true,
    owner,
    repoName: cleanRepoName,
    branch: targetBranch,
    repoUrl,
    actionsUrl,
    uploadedCount,
    reusedCount,
    totalFiles: finalEntries.length,
    message: `Đã đẩy ${finalEntries.length} tệp từ "${params.parsedZip.fileName}" lên ${owner}/${cleanRepoName} (nhánh ${targetBranch}) thành công!${
      reusedCount > 0 ? ` (${reusedCount} tệp không đổi được giữ nguyên siêu tốc).` : ''
    }`,
  };
}
