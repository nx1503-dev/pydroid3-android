import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileArchive,
  FileCode,
  FolderOpen,
  GitBranch,
  Key,
  Eye,
  EyeOff,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import {
  GitHubZipPushProgress,
  GitHubZipPushResult,
  ParsedProjectZipSummary,
  parseProjectZipFile,
  pushParsedZipToGitHub,
  sanitizeGitHubRepoName,
} from '../utils/githubZipPush';

interface GitHubZipPushModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialToken: string;
  initialRepoName: string;
  onTokenSynced?: (token: string) => void;
  onRepoNameSynced?: (repoName: string) => void;
}

export const GitHubZipPushModal: React.FC<GitHubZipPushModalProps> = ({
  isOpen,
  onClose,
  initialToken,
  initialRepoName,
  onTokenSynced,
  onRepoNameSynced,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [skipJunkDirs, setSkipJunkDirs] = useState<boolean>(true);
  const [parsedZip, setParsedZip] = useState<ParsedProjectZipSummary | null>(null);
  const [isParsingZip, setIsParsingZip] = useState<boolean>(false);
  const [zipError, setZipError] = useState<string | null>(null);
  const [showFilePreview, setShowFilePreview] = useState<boolean>(false);

  const [token, setToken] = useState<string>(initialToken || '');
  const [showToken, setShowToken] = useState<boolean>(false);
  const [repoName, setRepoName] = useState<string>(initialRepoName || 'pydroid3-android');
  const [branch, setBranch] = useState<string>('main');
  const [commitMessage, setCommitMessage] = useState<string>(
    'Upload source from ZIP via Pydroid 3 APK'
  );
  const [injectWorkflowIfMissing, setInjectWorkflowIfMissing] = useState<boolean>(true);
  const [replaceAllFiles, setReplaceAllFiles] = useState<boolean>(true);

  const [isPushing, setIsPushing] = useState<boolean>(false);
  const [progress, setProgress] = useState<GitHubZipPushProgress | null>(null);
  const [pushResult, setPushResult] = useState<GitHubZipPushResult | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (initialToken && !token) setToken(initialToken);
      if (initialRepoName && repoName === 'pydroid3-android') setRepoName(initialRepoName);
    }
  }, [isOpen, initialToken, initialRepoName]);

  if (!isOpen) return null;

  const openExternalUrl = (url: string) => {
    const bridge = (window as any).AndroidFileBridge;
    if (bridge && typeof bridge.openExternalBrowser === 'function') {
      try {
        if (bridge.openExternalBrowser(url)) return;
      } catch (_) {}
    }
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const loadAndParseZip = async (file: File, skipJunk: boolean) => {
    setSelectedFile(file);
    setIsParsingZip(true);
    setZipError(null);
    setPushResult(null);
    setPushError(null);
    try {
      const summary = await parseProjectZipFile(file, { skipJunkDirs: skipJunk });
      setParsedZip(summary);
      if (
        (!repoName || repoName === 'pydroid3-android') &&
        summary.unwrappedRootFolder &&
        summary.unwrappedRootFolder.length >= 2
      ) {
        const suggested = sanitizeGitHubRepoName(
          summary.unwrappedRootFolder.replace(/-(main|master)$/i, '')
        );
        if (suggested && suggested !== 'pydroid3-android') {
          setRepoName(suggested);
          if (onRepoNameSynced) onRepoNameSynced(suggested);
        }
      }
    } catch (err: any) {
      setParsedZip(null);
      setZipError(err?.message || 'Không thể đọc tệp .zip này.');
    } finally {
      setIsParsingZip(false);
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await loadAndParseZip(file, skipJunkDirs);
  };

  const handleToggleSkipJunk = async (checked: boolean) => {
    setSkipJunkDirs(checked);
    if (selectedFile) {
      await loadAndParseZip(selectedFile, checked);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (isPushing || isParsingZip) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await loadAndParseZip(file, skipJunkDirs);
    }
  };

  const handleStartPush = async () => {
    if (!parsedZip || isPushing) return;

    setIsPushing(true);
    setPushResult(null);
    setPushError(null);
    setProgress({
      phase: 'auth',
      current: 0,
      total: parsedZip.entries.length,
      reusedCount: 0,
      message: 'Đang kết nối GitHub...',
    });

    try {
      const result = await pushParsedZipToGitHub({
        token,
        repoName,
        branch,
        commitMessage,
        parsedZip,
        injectDefaultApkWorkflow: injectWorkflowIfMissing,
        replaceAllFiles,
        onProgress: (p) => setProgress(p),
      });

      const trimmedToken = token.trim();
      try {
        localStorage.setItem('pydroid3_gh_token', trimmedToken);
      } catch (_) {}
      if (onTokenSynced) onTokenSynced(trimmedToken);
      if (onRepoNameSynced) onRepoNameSynced(result.repoName);

      setPushResult(result);
    } catch (err: any) {
      setPushError(err?.message || 'Không thể đẩy tệp ZIP lên GitHub. Vui lòng thử lại.');
    } finally {
      setIsPushing(false);
    }
  };

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.current / progress.total) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm p-3"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isPushing) onClose();
      }}
    >
      <div className="w-full max-w-lg max-h-[90vh] bg-[#161622] border border-indigo-500/40 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-gray-200">
        {/* Header */}
        <div className="px-4 py-3 bg-[#12121d] border-b border-[#262538] flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-2 min-w-0">
            <div className="p-1.5 rounded-lg bg-indigo-500/20 border border-indigo-400/30 shrink-0">
              <FileArchive className="w-4 h-4 text-indigo-300" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-gray-100 truncate">
                Nhập tệp .ZIP đẩy lên GitHub & Tạo APK
              </h3>
              <p className="text-[10px] text-gray-400 truncate">
                Chọn mã nguồn .zip từ bộ nhớ điện thoại để đẩy trực tiếp lên GitHub
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isPushing}
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-[#232336] transition cursor-pointer disabled:opacity-40"
            title="Đóng cửa sổ"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
          {/* Bước 1: Chọn tệp ZIP */}
          <div className="p-3 rounded-xl bg-[#0e101d] border border-indigo-500/30 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-indigo-300 flex items-center space-x-1.5">
                <Smartphone className="w-3.5 h-3.5 text-cyan-400" />
                <span>Bước 1: Chọn tệp .ZIP trong bộ nhớ máy</span>
              </span>
              {parsedZip && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                  Sẵn sàng ({parsedZip.entries.length} tệp)
                </span>
              )}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream,*/*"
              onChange={handleFileInputChange}
              className="hidden"
            />

            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={handleDrop}
              onClick={() => {
                if (!isPushing && !isParsingZip) fileInputRef.current?.click();
              }}
              className={`p-3.5 rounded-xl border-2 border-dashed transition cursor-pointer flex flex-col items-center justify-center text-center space-y-1.5 ${
                parsedZip
                  ? 'border-emerald-500/45 bg-emerald-950/15 hover:bg-emerald-950/25'
                  : 'border-indigo-500/40 bg-[#151728] hover:border-indigo-400 hover:bg-[#1a1d32]'
              }`}
            >
              {isParsingZip ? (
                <>
                  <RefreshCw className="w-6 h-6 text-indigo-400 animate-spin" />
                  <span className="font-semibold text-indigo-200">
                    Đang đọc & kiểm tra cấu trúc tệp .ZIP...
                  </span>
                </>
              ) : parsedZip ? (
                <>
                  <FolderOpen className="w-6 h-6 text-emerald-400" />
                  <div className="font-bold text-emerald-200 break-all">{parsedZip.fileName}</div>
                  <div className="text-[11px] text-gray-300">
                    Dung lượng: {(parsedZip.zipSizeBytes / (1024 * 1024)).toFixed(2)} MB •{' '}
                    <span className="text-emerald-300 font-semibold">
                      {parsedZip.entries.length} tệp hợp lệ
                    </span>
                    {parsedZip.skippedCount > 0 && (
                      <span className="text-gray-400">
                        {' '}
                        (đã bỏ qua {parsedZip.skippedCount} tệp rác/build)
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-sky-300 underline">
                    Bấm để chọn tệp .ZIP khác
                  </span>
                </>
              ) : (
                <>
                  <FolderOpen className="w-6 h-6 text-indigo-400" />
                  <span className="font-bold text-gray-100">
                    Bấm để chọn tệp .ZIP từ bộ nhớ điện thoại
                  </span>
                  <span className="text-[10px] text-gray-400">
                    Ví dụ: pydroid3-android-source.zip trong thư mục Download
                  </span>
                </>
              )}
            </div>

            <label className="flex items-center space-x-2 text-[11px] text-gray-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={skipJunkDirs}
                disabled={isPushing || isParsingZip}
                onChange={(e) => handleToggleSkipJunk(e.target.checked)}
                className="rounded border-gray-600 bg-[#181826] text-indigo-500 focus:ring-indigo-500"
              />
              <span>
                Tự bỏ qua thư mục nặng/rác (<code>node_modules</code>, <code>.git</code>,{' '}
                <code>dist</code>, <code>build</code>)
              </span>
            </label>

            {zipError && (
              <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-rose-300 text-[11px] flex items-start space-x-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                <span>{zipError}</span>
              </div>
            )}

            {parsedZip && (
              <div className="space-y-2 pt-0.5">
                {parsedZip.unwrappedRootFolder && (
                  <div className="p-2 rounded-lg bg-sky-500/10 border border-sky-500/30 text-sky-200 text-[10px]">
                    ✓ Đã tự động gỡ thư mục bọc ngoài{' '}
                    <code className="font-mono text-sky-300">{parsedZip.unwrappedRootFolder}/</code>{' '}
                    để mã nguồn nằm gọn ở thư mục gốc repository.
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5 text-[10px]">
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      parsedZip.hasPackageJson
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-gray-800/70 border-gray-700 text-gray-400'
                    }`}
                  >
                    {parsedZip.hasPackageJson ? '✓' : '•'} package.json
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      parsedZip.hasAndroidDir
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-gray-800/70 border-gray-700 text-gray-400'
                    }`}
                  >
                    {parsedZip.hasAndroidDir ? '✓' : '•'} android/
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      parsedZip.hasSrcDir
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-gray-800/70 border-gray-700 text-gray-400'
                    }`}
                  >
                    {parsedZip.hasSrcDir ? '✓' : '•'} src/
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      parsedZip.hasWorkflowFile || injectWorkflowIfMissing
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                        : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                    }`}
                  >
                    {parsedZip.hasWorkflowFile
                      ? '✓ .github/workflows'
                      : injectWorkflowIfMissing
                        ? '+ Tự thêm build-apk.yml'
                        : '⚠ Chưa có build-apk.yml'}
                  </span>
                </div>

                {!parsedZip.hasWorkflowFile && parsedZip.hasAndroidDir && (
                  <label className="flex items-center space-x-2 text-[11px] text-amber-200 cursor-pointer select-none bg-amber-500/10 border border-amber-500/25 rounded-lg p-2">
                    <input
                      type="checkbox"
                      checked={injectWorkflowIfMissing}
                      disabled={isPushing}
                      onChange={(e) => setInjectWorkflowIfMissing(e.target.checked)}
                      className="rounded border-amber-500/50 bg-[#181826] text-amber-500"
                    />
                    <span>
                      Tệp ZIP chưa có file workflow. Tự thêm{' '}
                      <code>.github/workflows/build-apk.yml</code> để GitHub Actions tự build APK.
                    </span>
                  </label>
                )}

                <button
                  type="button"
                  onClick={() => setShowFilePreview(!showFilePreview)}
                  className="text-[11px] text-indigo-300 hover:text-indigo-200 flex items-center space-x-1 cursor-pointer"
                >
                  <FileCode className="w-3.5 h-3.5" />
                  <span>
                    {showFilePreview
                      ? 'Ẩn danh sách tệp'
                      : `Xem danh sách tệp sẽ đẩy (${parsedZip.entries.length})`}
                  </span>
                  {showFilePreview ? (
                    <ChevronUp className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                </button>

                {showFilePreview && (
                  <div className="max-h-32 overflow-y-auto p-2 rounded-lg bg-[#090a12] border border-[#25253a] font-mono text-[10px] text-gray-300 space-y-0.5">
                    {parsedZip.entries.slice(0, 80).map((entry) => (
                      <div key={entry.path} className="truncate">
                        {entry.executable ? '⚙ ' : '📄 '}
                        {entry.path}
                      </div>
                    ))}
                    {parsedZip.entries.length > 80 && (
                      <div className="text-gray-500 italic pt-1">
                        ... và {parsedZip.entries.length - 80} tệp khác
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Bước 2: Thông tin GitHub */}
          <div className="p-3 rounded-xl bg-[#0e101d] border border-[#262538] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-amber-300 flex items-center space-x-1.5">
                <Key className="w-3.5 h-3.5 text-amber-400" />
                <span>Bước 2: Kết nối GitHub & Repository đích</span>
              </span>
              <button
                type="button"
                onClick={() =>
                  openExternalUrl(
                    'https://github.com/settings/tokens/new?scopes=repo,workflow&description=Pydroid3-APK-Builder'
                  )
                }
                className="text-amber-400 hover:text-amber-300 text-[10px] flex items-center space-x-0.5 underline font-semibold cursor-pointer"
              >
                <span>Lấy Token (repo + workflow)</span>
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-gray-400 block">
                GitHub Personal Access Token:
              </label>
              <div className="relative">
                <input
                  type={showToken ? 'text' : 'password'}
                  placeholder="Dán mã ghp_... hoặc github_pat_... vào đây"
                  value={token}
                  disabled={isPushing}
                  onChange={(e) => {
                    setToken(e.target.value);
                    if (onTokenSynced) onTokenSynced(e.target.value);
                  }}
                  className="w-full bg-[#181826] border border-[#2b2a3f] rounded-lg px-2.5 py-1.5 text-xs text-gray-100 placeholder-gray-500 outline-none focus:border-indigo-400 font-mono pr-8"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-200 cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-gray-400 block">Tên Repository:</label>
                <input
                  type="text"
                  placeholder="pydroid3-android"
                  value={repoName}
                  disabled={isPushing}
                  onChange={(e) => {
                    setRepoName(e.target.value);
                    if (onRepoNameSynced) onRepoNameSynced(e.target.value);
                  }}
                  className="w-full bg-[#181826] border border-[#2b2a3f] rounded-lg px-2.5 py-1.5 text-xs text-gray-100 outline-none focus:border-indigo-400 font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-gray-400 flex items-center space-x-1">
                  <GitBranch className="w-3 h-3 text-gray-400" />
                  <span>Nhánh (Branch):</span>
                </label>
                <input
                  type="text"
                  placeholder="main"
                  value={branch}
                  disabled={isPushing}
                  onChange={(e) => setBranch(e.target.value)}
                  className="w-full bg-[#181826] border border-[#2b2a3f] rounded-lg px-2.5 py-1.5 text-xs text-gray-100 outline-none focus:border-indigo-400 font-mono"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] text-gray-400 block">Nội dung Commit:</label>
              <input
                type="text"
                value={commitMessage}
                disabled={isPushing}
                onChange={(e) => setCommitMessage(e.target.value)}
                className="w-full bg-[#181826] border border-[#2b2a3f] rounded-lg px-2.5 py-1.5 text-xs text-gray-100 outline-none focus:border-indigo-400"
              />
            </div>

            <label className="flex items-center space-x-2 text-[11px] text-gray-300 cursor-pointer select-none pt-0.5">
              <input
                type="checkbox"
                checked={replaceAllFiles}
                disabled={isPushing}
                onChange={(e) => setReplaceAllFiles(e.target.checked)}
                className="rounded border-gray-600 bg-[#181826] text-indigo-500 focus:ring-indigo-500"
              />
              <span>Đồng bộ sạch toàn bộ nhánh theo đúng tệp ZIP (khuyên dùng)</span>
            </label>

            <div className="text-[10px] text-gray-400 flex items-center space-x-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Token chỉ gửi trực tiếp qua HTTPS tới api.github.com từ thiết bị của bạn.</span>
            </div>
          </div>

          {/* Thanh tiến trình đẩy */}
          {progress && (isPushing || pushResult) && (
            <div className="p-3 rounded-xl bg-[#0e101d] border border-indigo-500/30 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-indigo-200 truncate pr-2">
                  {progress.message}
                </span>
                <span className="font-mono text-indigo-300 shrink-0">{pct}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-[#1b1c2e] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400 transition-all duration-200"
                  style={{ width: `${pct}%` }}
                />
              </div>
              {progress.reusedCount > 0 && (
                <div className="text-[10px] text-emerald-300">
                  ⚡ Tái sử dụng {progress.reusedCount} tệp giống nhau trên GitHub để tăng tốc tải lên.
                </div>
              )}
            </div>
          )}

          {/* Thông báo lỗi */}
          {pushError && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/35 text-rose-300 text-[11px] space-y-2">
              <div className="flex items-start space-x-1.5 font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                <span>{pushError}</span>
              </div>
              <button
                type="button"
                onClick={() =>
                  openExternalUrl(
                    'https://github.com/settings/tokens/new?scopes=repo,workflow&description=Pydroid3-APK-Builder'
                  )
                }
                className="w-full py-1.5 px-3 bg-amber-400 hover:bg-amber-300 text-black font-bold rounded-lg text-xs flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>🔑 Tạo Token mới (Đã tích sẵn repo + workflow)</span>
              </button>
            </div>
          )}

          {/* Kết quả thành công */}
          {pushResult && pushResult.ok && (
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/35 text-emerald-200 text-[11px] space-y-2">
              <div className="flex items-start space-x-1.5 font-semibold">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                <span>{pushResult.message}</span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  onClick={() => openExternalUrl(pushResult.actionsUrl)}
                  className="flex-1 py-2 px-3 bg-emerald-500 hover:bg-emerald-400 text-black font-extrabold rounded-lg text-xs flex items-center justify-center space-x-1.5 cursor-pointer shadow"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>👉 Mở GitHub Actions tải APK</span>
                </button>
                <button
                  type="button"
                  onClick={() => openExternalUrl(pushResult.repoUrl)}
                  className="py-2 px-3 bg-[#1e2038] hover:bg-[#2a2d4d] text-gray-100 font-bold rounded-lg text-xs flex items-center justify-center space-x-1.5 border border-[#3a3d66] cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Xem Repo</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-[#12121d] border-t border-[#262538] flex items-center justify-end space-x-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={isPushing}
            className="px-3.5 py-2 rounded-lg bg-[#232236] hover:bg-[#2f2e47] text-gray-200 text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            Đóng
          </button>
          <button
            type="button"
            onClick={handleStartPush}
            disabled={!parsedZip || !token.trim() || isPushing || isParsingZip}
            className="flex-1 sm:flex-none px-4 py-2 rounded-lg bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 active:scale-95 text-white font-bold text-xs flex items-center justify-center space-x-1.5 cursor-pointer shadow-lg disabled:opacity-40"
          >
            {isPushing ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Đang đẩy lên GitHub...</span>
              </>
            ) : (
              <>
                <Rocket className="w-3.5 h-3.5" />
                <span>Đẩy ZIP lên GitHub & Tạo APK</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
