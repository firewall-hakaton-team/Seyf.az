/*
 * SeyfBadges.dll: File Explorer status badges (icon overlays) for the Seyf drive.
 *
 * Four overlay handlers (IShellIconOverlayIdentifier), one per badge: stored, syncing, attention, failed. Explorer asks
 * each handler "is this path yours?"; the answer comes from the running Seyf app over a per-user named pipe, which knows
 * each item's state (Seyf.Windows/Platform/BadgeServer.cs). Nothing is cached on disk and nothing is logged.
 *
 * Cheap for every other path: the app publishes its drive letter and pipe name under HKCU\Software\Seyf\Badges while the
 * drive is mounted; a path on any other drive is answered "no" without leaving this process. When Seyf is locked or
 * not running, the key is gone and no item has a badge.
 *
 * Wire protocol (keep in step with BadgeServer.cs and the BadgeState enum):
 *   request:  uint16 n (little endian), then n UTF-16LE code units of the full path ("S:\a\b.pdf")
 *   response: one byte, 0 none, 1 stored, 2 syncing, 3 attention, 4 failed
 *
 * Build: apps/windows/SeyfBadges/build.sh (zig cc, x86_64-windows-gnu). Registration is done by
 * "Seyf.exe --install-badges" (HKLM: Explorer reads overlay handlers only from there, so this needs admin once).
 */
#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#define CINTERFACE
#include <windows.h>
#include <objbase.h>

#define BADGES 4
#ifndef ISIOI_ICONFILE
#define ISIOI_ICONFILE 0x00000001
#define ISIOI_ICONINDEX 0x00000002
#endif

static wchar_t upper(wchar_t c) { return c >= L'a' && c <= L'z' ? (wchar_t)(c - 32) : c; }

/* CLSIDs, in BadgeState order (1..4). Also in BadgeInstall.cs. */
static const CLSID CLSIDS[BADGES] = {
    {0x4311D893, 0x6458, 0x4AB8, {0xA5, 0x45, 0x66, 0xF3, 0xD4, 0xDA, 0xBB, 0x76}}, /* stored */
    {0x44D95D7B, 0x9AB3, 0x4CFB, {0xA7, 0x6D, 0x25, 0xDC, 0x4F, 0x86, 0xBE, 0x3E}}, /* syncing */
    {0xBD22A2E8, 0x4CF0, 0x4004, {0x8D, 0x67, 0x7A, 0x8E, 0x83, 0xB7, 0x91, 0xD3}}, /* attention */
    {0x54BDACAC, 0x72B6, 0x419A, {0xA1, 0xFF, 0x82, 0xC6, 0x68, 0xCB, 0x8C, 0x18}}, /* failed */
};
static const wchar_t *ICONS[BADGES] = {L"badge-stored.ico", L"badge-syncing.ico", L"badge-attention.ico", L"badge-failed.ico"};

static const IID IID_Overlay = {0x0C6C4200, 0xC589, 0x11D0, {0x99, 0x9A, 0x00, 0xC0, 0x4F, 0xD6, 0x55, 0xE1}};

static HMODULE g_module;
static volatile LONG g_objects;
static volatile LONG g_locks;

/* ---------------- what the app publishes ---------------- */

static SRWLOCK g_cfg_lock = SRWLOCK_INIT;
static wchar_t g_drive;           /* 'S', or 0 when no Seyf drive is mounted */
static wchar_t g_pipe[160];
static ULONGLONG g_cfg_at;

static void read_config(wchar_t *drive, wchar_t *pipe, size_t pipe_cap)
{
    ULONGLONG now = GetTickCount64();
    AcquireSRWLockExclusive(&g_cfg_lock);
    if (g_cfg_at == 0 || now - g_cfg_at > 2000) {
        wchar_t d[8] = {0};
        DWORD cb = sizeof(d);
        g_drive = 0;
        g_pipe[0] = 0;
        if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\Seyf\\Badges", L"Drive", RRF_RT_REG_SZ, NULL, d, &cb) == ERROR_SUCCESS && d[0]) {
            cb = sizeof(g_pipe);
            if (RegGetValueW(HKEY_CURRENT_USER, L"Software\\Seyf\\Badges", L"Pipe", RRF_RT_REG_SZ, NULL, g_pipe, &cb) == ERROR_SUCCESS
                && wcsncmp(g_pipe, L"\\\\.\\pipe\\", 9) == 0)
                g_drive = upper(d[0]);
            else
                g_pipe[0] = 0;
        }
        g_cfg_at = now;
    }
    *drive = g_drive;
    lstrcpynW(pipe, g_pipe, (int)pipe_cap);
    ReleaseSRWLockExclusive(&g_cfg_lock);
}

/* ---------------- a small answer cache: the four handlers ask about the same path in a row ---------------- */

#define CACHE 64
#define MAXPATH 1024
typedef struct { wchar_t path[MAXPATH]; BYTE state; ULONGLONG at; } Entry;
static Entry g_cache[CACHE];
static int g_next;
static SRWLOCK g_cache_lock = SRWLOCK_INIT;

static int cache_get(const wchar_t *path, BYTE *state)
{
    ULONGLONG now = GetTickCount64();
    int hit = 0;
    AcquireSRWLockShared(&g_cache_lock);
    for (int i = 0; i < CACHE; i++)
        if (g_cache[i].at && now - g_cache[i].at < 1000 && lstrcmpiW(g_cache[i].path, path) == 0) {
            *state = g_cache[i].state;
            hit = 1;
            break;
        }
    ReleaseSRWLockShared(&g_cache_lock);
    return hit;
}

static void cache_put(const wchar_t *path, BYTE state)
{
    AcquireSRWLockExclusive(&g_cache_lock);
    Entry *e = &g_cache[g_next];
    g_next = (g_next + 1) % CACHE;
    lstrcpynW(e->path, path, MAXPATH);
    e->state = state;
    e->at = GetTickCount64();
    ReleaseSRWLockExclusive(&g_cache_lock);
}

/* One overlapped pipe operation with a deadline, so a stuck app can never hang Explorer. */
static BOOL io(HANDLE h, BOOL write, void *buf, DWORD n)
{
    OVERLAPPED ov = {0};
    DWORD done = 0;
    BOOL ok;
    ov.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!ov.hEvent) return FALSE;
    ok = write ? WriteFile(h, buf, n, NULL, &ov) : ReadFile(h, buf, n, NULL, &ov);
    if (!ok && GetLastError() == ERROR_IO_PENDING) {
        if (WaitForSingleObject(ov.hEvent, 500) != WAIT_OBJECT_0) {
            CancelIoEx(h, &ov);
            GetOverlappedResult(h, &ov, &done, TRUE);
            CloseHandle(ov.hEvent);
            return FALSE;
        }
        ok = TRUE;
    }
    if (ok) ok = GetOverlappedResult(h, &ov, &done, FALSE) && done == n;
    CloseHandle(ov.hEvent);
    return ok;
}

/*
 * Connects to the app's pipe. Explorer asks about many items at once from several threads, so every pipe instance can
 * be busy (ERROR_PIPE_BUSY) or between two clients (ERROR_FILE_NOT_FOUND for a moment): wait and try again, up to
 * about 400 ms in all, rather than answer "no badge" (Explorer would not ask again until the item changes).
 */
static HANDLE connect_pipe(const wchar_t *pipe)
{
    for (int attempt = 0; attempt < 8; attempt++) {
        HANDLE h = CreateFileW(pipe, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_FLAG_OVERLAPPED, NULL);
        DWORD err;
        if (h != INVALID_HANDLE_VALUE) return h;
        err = GetLastError();
        if (err == ERROR_PIPE_BUSY) WaitNamedPipeW(pipe, 50);
        else if (err == ERROR_FILE_NOT_FOUND) Sleep(25);
        else return INVALID_HANDLE_VALUE;
    }
    return INVALID_HANDLE_VALUE;
}

/* The state (0..4), or -1 if the app didn't answer: then nothing is cached, so the next question asks again. */
static int ask(const wchar_t *pipe, const wchar_t *path)
{
    size_t len = lstrlenW(path);
    BYTE req[2 + MAXPATH * 2];
    BYTE state = 0;
    HANDLE h;
    if (len == 0 || len >= MAXPATH) return 0;
    h = connect_pipe(pipe);
    if (h == INVALID_HANDLE_VALUE) return -1;
    req[0] = (BYTE)(len & 0xFF);
    req[1] = (BYTE)(len >> 8);
    memcpy(req + 2, path, len * 2);
    if (!io(h, TRUE, req, (DWORD)(2 + len * 2)) || !io(h, FALSE, &state, 1) || state > BADGES) {
        CloseHandle(h);
        return -1;
    }
    CloseHandle(h);
    return state;
}

static BYTE state_of(const wchar_t *path)
{
    wchar_t drive, pipe[160];
    BYTE s;
    int answer;
    if (!path) return 0;
    read_config(&drive, pipe, 160);
    /* only "X:\something" on the Seyf drive; the drive root itself has no badge */
    if (!drive || !path[0] || path[1] != L':' || path[2] != L'\\' || !path[3]) return 0;
    if (upper(path[0]) != drive) return 0;
    if (cache_get(path, &s)) return s;
    answer = ask(pipe, path);
    if (answer < 0) return 0;
    s = (BYTE)answer;
    cache_put(path, s);
    return s;
}

/* ---------------- IShellIconOverlayIdentifier ---------------- */

/* Declared here: the vtable layout of IShellIconOverlayIdentifier (IUnknown, then its three methods). */
typedef struct Overlay Overlay;
typedef struct {
    HRESULT(STDMETHODCALLTYPE *QueryInterface)(Overlay *, REFIID, void **);
    ULONG(STDMETHODCALLTYPE *AddRef)(Overlay *);
    ULONG(STDMETHODCALLTYPE *Release)(Overlay *);
    HRESULT(STDMETHODCALLTYPE *IsMemberOf)(Overlay *, LPCWSTR, DWORD);
    HRESULT(STDMETHODCALLTYPE *GetOverlayInfo)(Overlay *, LPWSTR, int, int *, DWORD *);
    HRESULT(STDMETHODCALLTYPE *GetPriority)(Overlay *, int *);
} OverlayVtbl;

struct Overlay {
    const OverlayVtbl *lpVtbl;
    volatile LONG refs;
    int badge; /* 0..3 = BadgeState 1..4 */
};

static HRESULT STDMETHODCALLTYPE ov_query(Overlay *self, REFIID riid, void **out)
{
    if (!out) return E_POINTER;
    if (IsEqualIID(riid, &IID_IUnknown) || IsEqualIID(riid, &IID_Overlay)) {
        *out = self;
        InterlockedIncrement(&self->refs);
        return S_OK;
    }
    *out = NULL;
    return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE ov_addref(Overlay *self)
{
    return (ULONG)InterlockedIncrement(&(self)->refs);
}

static ULONG STDMETHODCALLTYPE ov_release(Overlay *self)
{
    Overlay *o = self;
    LONG n = InterlockedDecrement(&o->refs);
    if (n == 0) {
        HeapFree(GetProcessHeap(), 0, o);
        InterlockedDecrement(&g_objects);
    }
    return (ULONG)n;
}

static HRESULT STDMETHODCALLTYPE ov_is_member(Overlay *self, LPCWSTR path, DWORD attrib)
{
    (void)attrib;
    return state_of(path) == (BYTE)((self)->badge + 1) ? S_OK : S_FALSE;
}

static HRESULT STDMETHODCALLTYPE ov_info(Overlay *self, LPWSTR file, int cch, int *index, DWORD *flags)
{
    wchar_t dir[MAX_PATH];
    DWORD n = GetModuleFileNameW(g_module, dir, MAX_PATH);
    wchar_t *slash;
    if (!file || !index || !flags || n == 0 || n >= MAX_PATH) return E_FAIL;
    slash = wcsrchr(dir, L'\\');
    if (!slash) return E_FAIL;
    slash[1] = 0;
    if ((int)(lstrlenW(dir) + lstrlenW(ICONS[(self)->badge]) + 1) > cch) return E_FAIL;
    lstrcpyW(file, dir);
    lstrcatW(file, ICONS[(self)->badge]);
    *index = 0;
    *flags = ISIOI_ICONFILE | ISIOI_ICONINDEX;
    return S_OK;
}

static HRESULT STDMETHODCALLTYPE ov_priority(Overlay *self, int *priority)
{
    (void)self;
    if (!priority) return E_POINTER;
    *priority = 0;
    return S_OK;
}

static const OverlayVtbl g_overlay_vtbl = {ov_query, ov_addref, ov_release, ov_is_member, ov_info, ov_priority};

/* ---------------- class factory ---------------- */

typedef struct {
    IClassFactoryVtbl *lpVtbl;
    int badge;
} Factory;

static HRESULT STDMETHODCALLTYPE cf_query(IClassFactory *self, REFIID riid, void **out)
{
    if (!out) return E_POINTER;
    if (IsEqualIID(riid, &IID_IUnknown) || IsEqualIID(riid, &IID_IClassFactory)) {
        *out = self;
        return S_OK;
    }
    *out = NULL;
    return E_NOINTERFACE;
}

static ULONG STDMETHODCALLTYPE cf_addref(IClassFactory *self) { (void)self; return 2; }
static ULONG STDMETHODCALLTYPE cf_release(IClassFactory *self) { (void)self; return 1; }

static HRESULT STDMETHODCALLTYPE cf_create(IClassFactory *self, IUnknown *outer, REFIID riid, void **out)
{
    Overlay *o;
    HRESULT hr;
    if (!out) return E_POINTER;
    *out = NULL;
    if (outer) return CLASS_E_NOAGGREGATION;
    o = (Overlay *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(Overlay));
    if (!o) return E_OUTOFMEMORY;
    o->lpVtbl = &g_overlay_vtbl;
    o->refs = 1;
    o->badge = ((Factory *)self)->badge;
    InterlockedIncrement(&g_objects);
    hr = ov_query(o, riid, out);
    ov_release(o);
    return hr;
}

static HRESULT STDMETHODCALLTYPE cf_lock(IClassFactory *self, BOOL lock)
{
    (void)self;
    if (lock) InterlockedIncrement(&g_locks);
    else InterlockedDecrement(&g_locks);
    return S_OK;
}

static IClassFactoryVtbl g_factory_vtbl = {cf_query, cf_addref, cf_release, cf_create, cf_lock};
static Factory g_factories[BADGES] = {
    {&g_factory_vtbl, 0}, {&g_factory_vtbl, 1}, {&g_factory_vtbl, 2}, {&g_factory_vtbl, 3}};

/* ---------------- exports (seyf_badges.def) ---------------- */

HRESULT WINAPI SeyfDllGetClassObject(REFCLSID clsid, REFIID riid, void **out)
{
    if (!out) return E_POINTER;
    *out = NULL;
    for (int i = 0; i < BADGES; i++)
        if (IsEqualCLSID(clsid, &CLSIDS[i])) return cf_query((IClassFactory *)&g_factories[i], riid, out);
    return CLASS_E_CLASSNOTAVAILABLE;
}

HRESULT WINAPI SeyfDllCanUnloadNow(void)
{
    return g_objects == 0 && g_locks == 0 ? S_OK : S_FALSE;
}

BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID reserved)
{
    (void)reserved;
    if (reason == DLL_PROCESS_ATTACH) {
        g_module = inst;
        DisableThreadLibraryCalls(inst);
    }
    return TRUE;
}
