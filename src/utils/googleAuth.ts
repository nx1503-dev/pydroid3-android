import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  browserPopupRedirectResolver,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  Auth,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const DEFAULT_RENDER_BACKEND_URL = 'https://pydroid3-android.onrender.com';
const RENDER_BACKEND_STORAGE_KEY = 'pydroid_render_backend_url';

export const GOOGLE_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/tasks',
];

export interface GoogleAccountProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
}

export function getRenderBackendUrl(): string {
  try {
    const saved = localStorage.getItem(RENDER_BACKEND_STORAGE_KEY);
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  } catch (_) {}
  return DEFAULT_RENDER_BACKEND_URL;
}

export function setRenderBackendUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (clean) {
      localStorage.setItem(RENDER_BACKEND_STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(RENDER_BACKEND_STORAGE_KEY);
    }
  } catch (_) {}
  return clean || DEFAULT_RENDER_BACKEND_URL;
}

export function isRunningInsideNativeApk(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  const hasCapacitorNative =
    cap !== undefined &&
    ((typeof cap?.isNativePlatform === 'function' && cap.isNativePlatform()) ||
      Boolean(cap?.Plugins));
  const isCapacitorHttpsLocalhost =
    window.location.protocol === 'https:' &&
    window.location.hostname === 'localhost' &&
    typeof navigator !== 'undefined' &&
    /Android/i.test(navigator.userAgent || '');
  return (
    window.location.protocol === 'capacitor:' ||
    (window as any).AndroidFileBridge !== undefined ||
    hasCapacitorNative ||
    isCapacitorHttpsLocalhost
  );
}

// Reuse existing Firebase app if already initialized.
// Use initializeAuth WITHOUT eager popupRedirectResolver at startup so mobile/iframe/APK environments
// do not proactively open and timeout on hidden __/auth/iframe pings during boot.
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
function createFirebaseAuth(firebaseApp: FirebaseApp): Auth {
  try {
    return initializeAuth(firebaseApp, {
      persistence: [
        indexedDBLocalPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
      ],
    });
  } catch {
    return getAuth(firebaseApp);
  }
}
const auth = createFirebaseAuth(app);

const provider = new GoogleAuthProvider();
for (const scope of GOOGLE_WORKSPACE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({
  prompt: 'select_account',
});

// In-memory only cache on Web; on native Android APK, synced with Android KeyStore SharedPreferences (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedProfile: GoogleAccountProfile | null = null;
const authListeners = new Set<
  (profile: GoogleAccountProfile | null, token: string | null) => void
>();

function saveApkSessionToNativeBridge(expiresAt: number) {
  if (typeof window === 'undefined' || !cachedProfile) return;
  const bridge = (window as any).AndroidFileBridge;
  if (bridge && typeof bridge.saveGoogleAuthSession === 'function') {
    try {
      bridge.saveGoogleAuthSession(
        JSON.stringify({
          accessToken: cachedAccessToken || '',
          uid: cachedProfile.uid,
          displayName: cachedProfile.displayName,
          email: cachedProfile.email,
          photoURL: cachedProfile.photoURL,
          savedAt: Date.now(),
          expiresAt,
        })
      );
    } catch (_) {}
  }
}

export function restoreApkGoogleSession(): boolean {
  if (typeof window === 'undefined' || !isRunningInsideNativeApk()) return false;
  const bridge = (window as any).AndroidFileBridge;
  if (!bridge || typeof bridge.loadGoogleAuthSession !== 'function') return false;
  try {
    const raw = bridge.loadGoogleAuthSession();
    if (!raw || typeof raw !== 'string') return false;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.uid) return false;

    cachedProfile = {
      uid: String(parsed.uid || 'apk_google_user'),
      displayName: String(parsed.displayName || parsed.email || 'Tài khoản Google'),
      email: String(parsed.email || ''),
      photoURL: String(parsed.photoURL || ''),
    };

    const token = typeof parsed.accessToken === 'string' ? parsed.accessToken : '';
    const expiresAt = typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0;
    if (token && (!expiresAt || Date.now() < expiresAt - 30_000)) {
      cachedAccessToken = token;
      return true;
    }

    // Token expired after >1 hour: keep cachedProfile remembered so user sees their account
    cachedAccessToken = null;
    return false;
  } catch (_) {
    return false;
  }
}

// Attempt immediate session restore at startup on APK
restoreApkGoogleSession();

function toProfile(user: User): GoogleAccountProfile {
  return {
    uid: user.uid,
    displayName: user.displayName || user.email || 'Người dùng Google',
    email: user.email || '',
    photoURL: user.photoURL || '',
  };
}

function notifyAuthListeners() {
  for (const cb of authListeners) {
    try {
      cb(cachedProfile, cachedAccessToken);
    } catch (_) {}
  }
}

export function subscribeGoogleAuth(
  cb: (profile: GoogleAccountProfile | null, token: string | null) => void
): () => void {
  authListeners.add(cb);
  cb(cachedProfile, cachedAccessToken);
  return () => {
    authListeners.delete(cb);
  };
}

export const initAuth = (
  onAuthSuccess?: (profile: GoogleAccountProfile, token: string) => void,
  onAuthFailure?: () => void
) => {
  // Retry native APK session restore when initAuth mounts
  if (isRunningInsideNativeApk()) {
    restoreApkGoogleSession();
    if (cachedProfile && cachedAccessToken) {
      if (onAuthSuccess) onAuthSuccess(cachedProfile, cachedAccessToken);
      notifyAuthListeners();
    } else if (cachedProfile) {
      if (onAuthFailure) onAuthFailure();
      notifyAuthListeners();
    }
  }

  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      cachedProfile = toProfile(user);
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(cachedProfile, cachedAccessToken);
        notifyAuthListeners();
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
        notifyAuthListeners();
      }
    } else if (!cachedApkBridgeSession()) {
      cachedAccessToken = null;
      cachedProfile = null;
      if (onAuthFailure) onAuthFailure();
      notifyAuthListeners();
    } else if (cachedProfile) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(cachedProfile, cachedAccessToken);
      } else if (onAuthFailure) {
        onAuthFailure();
      }
      notifyAuthListeners();
    }
  });
};

function cachedApkBridgeSession(): boolean {
  return Boolean(isRunningInsideNativeApk() && cachedProfile);
}

// Register native Android APK callback (receives URL fragment from system Chrome browser)
if (typeof window !== 'undefined') {
  (window as any).__handleApkGoogleAuthCallback = (fragmentString: string) => {
    try {
      const cleanFragment = String(fragmentString || '').replace(/^#/, '');
      const params = new URLSearchParams(cleanFragment);
      const token = params.get('access_token');
      if (!token) return 'ignored';

      const now = Date.now();
      const rawExpiresAt = Number(params.get('expires_at') || 0);
      const expiresAt = rawExpiresAt > now ? rawExpiresAt : now + 55 * 60 * 1000;

      cachedAccessToken = token;
      cachedProfile = {
        uid: params.get('uid') || 'apk_google_user',
        displayName: params.get('name') || params.get('email') || 'Tài khoản Google',
        email: params.get('email') || '',
        photoURL: params.get('photo') || '',
      };

      saveApkSessionToNativeBridge(expiresAt);
      notifyAuthListeners();
      window.dispatchEvent(
        new CustomEvent('pydroid:google-auth-updated', {
          detail: { profile: cachedProfile, hasToken: true },
        })
      );
      return 'ok';
    } catch (err) {
      console.warn('APK Google auth callback parse warning:', err);
      return 'error';
    }
  };
}

export function getApkAuthBridgeUrl(loginHint?: string): string {
  const backendUrl = getRenderBackendUrl();
  const base = `${backendUrl}/?apk_auth=1`;
  const effectiveHint = (loginHint || cachedProfile?.email || '').trim();
  if (effectiveHint) {
    return `${base}&login_hint=${encodeURIComponent(effectiveHint)}`;
  }
  return base;
}

export function launchApkSystemBrowserAuth(loginHint?: string): boolean {
  if (typeof window === 'undefined') return false;
  const targetUrl = getApkAuthBridgeUrl(loginHint);

  // 1. Prefer native AndroidFileBridge.openExternalBrowser
  const bridge = (window as any).AndroidFileBridge;
  if (bridge && typeof bridge.openExternalBrowser === 'function') {
    try {
      if (bridge.openExternalBrowser(targetUrl)) {
        return true;
      }
    } catch (_) {}
  }

  // 2. Fallback for Capacitor BridgeWebViewClient:
  // Navigating to an external origin outside https://localhost is intercepted by
  // Bridge.launchIntent() -> Intent(ACTION_VIEW) opening Chrome while keeping WebView intact.
  if (isRunningInsideNativeApk()) {
    try {
      const a = document.createElement('a');
      a.href = targetUrl;
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try {
          document.body.removeChild(a);
        } catch (_) {}
      }, 500);
      return true;
    } catch (_) {}
  }

  return false;
}

export const googleSignIn = async (options?: {
  forcePopup?: boolean;
  loginHint?: string;
}): Promise<{ profile: GoogleAccountProfile; accessToken: string } | null> => {
  // In native Android APK, Google blocks embedded WebViews (disallowed_useragent) and
  // https://localhost is not an authorized domain. Always open system Chrome on Render web app
  // which returns via deep-link fragment (com.pydroid3.web://auth-callback#...).
  if (isRunningInsideNativeApk() && !options?.forcePopup) {
    const launched = launchApkSystemBrowserAuth(options?.loginHint);
    if (launched) {
      return null;
    }
    throw new Error(
      'Không thể tự động mở trình duyệt Chrome để đăng nhập Google. Vui lòng bấm liên kết mở trình duyệt bên dưới hoặc cập nhật bản APK mới nhất.'
    );
  }

  if (isSigningIn) {
    return null;
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineError: any = new Error('Thiết bị đang ngoại tuyến (offline). Vui lòng kết nối mạng và thử lại.');
    offlineError.code = 'auth/network-request-failed';
    throw offlineError;
  }

  try {
    isSigningIn = true;
    const activeProvider = options?.loginHint
      ? (() => {
          const hinted = new GoogleAuthProvider();
          for (const scope of GOOGLE_WORKSPACE_SCOPES) {
            hinted.addScope(scope);
          }
          hinted.setCustomParameters({
            login_hint: options.loginHint,
            prompt: 'select_account',
          });
          return hinted;
        })()
      : provider;

    const result = await signInWithPopup(auth, activeProvider, browserPopupRedirectResolver);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Không nhận được mã truy cập Google từ Firebase Auth.');
    }

    cachedAccessToken = credential.accessToken;
    cachedProfile = toProfile(result.user);
    notifyAuthListeners();
    return { profile: cachedProfile, accessToken: cachedAccessToken };
  } catch (error: any) {
    const code = error?.code || '';
    // Closing, cancelling, or encountering transient network/iframe blocks during OAuth is non-fatal
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/popup-blocked' ||
      code === 'auth/network-request-failed'
    ) {
      console.info('Google Sign-In interrupted:', code);
    } else {
      console.warn('Google Sign-In warning:', code || error?.message || error);
    }
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const getCurrentGoogleProfile = (): GoogleAccountProfile | null => {
  return cachedProfile;
};

export const clearAccessTokenInMemory = () => {
  cachedAccessToken = null;
  if (isRunningInsideNativeApk() && cachedProfile) {
    saveApkSessionToNativeBridge(0);
  }
  notifyAuthListeners();
};

export const logout = async () => {
  cachedAccessToken = null;
  cachedProfile = null;
  if (typeof window !== 'undefined') {
    const bridge = (window as any).AndroidFileBridge;
    if (bridge && typeof bridge.clearGoogleAuthSession === 'function') {
      try {
        bridge.clearGoogleAuthSession();
      } catch (_) {}
    }
  }
  try {
    if (auth.currentUser) {
      await auth.signOut();
    }
  } catch (_) {}
  notifyAuthListeners();
};

export function formatGoogleAuthErrorMessage(err: any): string {
  const code = err?.code || '';
  const msg = err?.message || String(err || '');

  if (code === 'auth/popup-closed-by-user') {
    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    return inIframe
      ? 'Cửa sổ đăng nhập Google đã bị đóng trước khi hoàn tất. Vui lòng thử bấm đăng nhập lại hoặc mở ứng dụng trong tab trình duyệt mới.'
      : 'Bạn đã đóng cửa sổ đăng nhập Google trước khi hoàn tất. Vui lòng bấm đăng nhập lại nếu muốn kết nối.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Trình duyệt đang chặn cửa sổ bật lên (Popup). Vui lòng cho phép mở popup hoặc mở ứng dụng ở tab mới rồi bấm đăng nhập lại.';
  }
  if (code === 'auth/network-request-failed') {
    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    return inIframe
      ? 'Không thể kết nối máy chủ xác thực Google (mạng chậm hoặc trình duyệt đang chặn iframe bên thứ ba). Vui lòng kiểm tra Wi-Fi/4G, tắt trình chặn quảng cáo hoặc mở ứng dụng trong tab trình duyệt mới rồi thử lại.'
      : 'Lỗi kết nối mạng khi xác thực Google. Vui lòng kiểm tra kết nối Internet, tắt trình chặn quảng cáo/VPN nếu có và thử lại.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return `Tên miền "${host}" chưa được thêm vào Authorized Domains trong Firebase Console (Authentication -> Settings -> Authorized domains).`;
  }
  if (code === 'auth/cancelled-popup-request') {
    return 'Yêu cầu đăng nhập trước đó đã bị hủy. Vui lòng thử lại.';
  }
  if (code === 'auth/web-storage-unsupported') {
    return 'Trình duyệt đang tắt cookie/lưu trữ web (Web Storage). Vui lòng bật lại để đăng nhập Google.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'Phương thức đăng nhập Google chưa được bật trong Firebase Console (Authentication -> Sign-in method).';
  }
  if (code === 'auth/internal-error') {
    return 'Lỗi nội bộ từ dịch vụ xác thực Google. Vui lòng tải lại trang và thử đăng nhập lại.';
  }
  if (msg.includes('disallowed_useragent')) {
    return 'Google không cho phép đăng nhập bên trong WebView nhúng. Hệ thống sẽ mở trình duyệt Chrome để đăng nhập an toàn.';
  }
  return msg || 'Không thể đăng nhập tài khoản Google lúc này.';
}
