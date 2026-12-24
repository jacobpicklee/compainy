// The login items the owner chose, through macOS's own list. The calls are old, but the newer ways
// need an admin password or raise a question on the screen.
import { createHash } from "node:crypto";
import { dlopen, FFIType as T, type Pointer, ptr, read } from "bun:ffi";
import { basename } from "node:path";
import type { LoginItems } from "./types.ts";

/**
 * macOS knows a login item by its path only. This makes the label that the room, the policy and
 * the cage call it by. The same for the same path, and never the same as a launch agent's.
 */
export function loginLabel(path: string): string {
  const name = basename(path, ".app").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `login-item.${name || "x"}.${createHash("sha256").update(path).digest("hex").slice(0, 8)}`;
}

/** RTLD_DEFAULT. */
const EVERYWHERE = -2;
const UTF8 = 0x08000100;
/** Without asking the owner anything, and without connecting to a disk that isn't there. */
const QUIETLY = 3;

function open() {
  const { symbols: ls } = dlopen("/System/Library/Frameworks/CoreServices.framework/CoreServices", {
    LSSharedFileListCreate: { args: [T.ptr, T.ptr, T.ptr], returns: T.ptr },
    LSSharedFileListCopySnapshot: { args: [T.ptr, T.ptr], returns: T.ptr },
    LSSharedFileListItemCopyResolvedURL: { args: [T.ptr, T.u32, T.ptr], returns: T.ptr },
    LSSharedFileListItemRemove: { args: [T.ptr, T.ptr], returns: T.i32 },
    LSSharedFileListInsertItemURL: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr, T.ptr], returns: T.ptr },
  });
  const { symbols: system } = dlopen("/usr/lib/libSystem.B.dylib", { dlsym: { args: [T.i64_fast, T.ptr], returns: T.ptr } });
  /** A value of CoreServices, not a function: where a new item goes. */
  const last = () => read.ptr(system.dlsym(EVERYWHERE, ptr(Buffer.from("kLSSharedFileListItemLast\0"))) as Pointer, 0) as Pointer;
  const { symbols: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFStringCreateWithCString: { args: [T.ptr, T.ptr, T.u32], returns: T.ptr },
    CFArrayGetCount: { args: [T.ptr], returns: T.i64_fast },
    CFArrayGetValueAtIndex: { args: [T.ptr, T.i64_fast], returns: T.ptr },
    CFURLGetFileSystemRepresentation: { args: [T.ptr, T.bool, T.ptr, T.i64_fast], returns: T.bool },
    CFURLCreateFromFileSystemRepresentation: { args: [T.ptr, T.ptr, T.i64_fast, T.bool], returns: T.ptr },
    CFRelease: { args: [T.ptr], returns: T.void },
  });
  return { ls, cf, last };
}
type Calls = ReturnType<typeof open>;
let calls: Calls | null = null;

/** Hands the list over while it's open, or gives `none` when macOS has none. */
function withList<R>(none: R, use: (list: Pointer, calls: Calls) => R): R {
  const { ls, cf } = (calls ??= open());
  const which = cf.CFStringCreateWithCString(null, ptr(Buffer.from("com.apple.LSSharedFileList.SessionLoginItems\0")), UTF8) as Pointer;
  const list = ls.LSSharedFileListCreate(null, which, null) as Pointer | null;
  cf.CFRelease(which);
  if (!list) return none;
  try {
    return use(list, calls);
  } finally {
    cf.CFRelease(list);
  }
}

function each(list: Pointer, { ls, cf }: Calls, see: (path: string, item: Pointer) => void) {
  const all = ls.LSSharedFileListCopySnapshot(list, ptr(new Uint32Array(1))) as Pointer | null;
  if (!all) return;
  const path = Buffer.alloc(1024);
  for (let i = 0; i < Number(cf.CFArrayGetCount(all)); i++) {
    const item = cf.CFArrayGetValueAtIndex(all, i) as Pointer;
    const url = ls.LSSharedFileListItemCopyResolvedURL(item, QUIETLY, null);
    if (!url) continue;
    if (cf.CFURLGetFileSystemRepresentation(url, true, ptr(path), path.length)) see(path.toString("utf8", 0, path.indexOf(0)), item);
    cf.CFRelease(url);
  }
  cf.CFRelease(all);
}

export const loginItems: LoginItems = {
  list: () =>
    withList([], (list, calls) => {
      const found: { name: string; path: string }[] = [];
      each(list, calls, (path) => found.push({ name: basename(path, ".app"), path }));
      return found;
    }),
  add: (wanted) =>
    withList(false, (list, { ls, cf, last }) => {
      const bytes = Buffer.from(wanted);
      const url = cf.CFURLCreateFromFileSystemRepresentation(null, ptr(bytes), bytes.length, true);
      if (!url) return false;
      const item = ls.LSSharedFileListInsertItemURL(list, last(), null, null, url, null, null);
      cf.CFRelease(url);
      if (item) cf.CFRelease(item);
      return item !== null;
    }),
  remove: (wanted) =>
    withList(false, (list, calls) => {
      let gone = false;
      each(list, calls, (path, item) => void (path === wanted && (gone = calls.ls.LSSharedFileListItemRemove(list, item) === 0)));
      return gone;
    }),
};
