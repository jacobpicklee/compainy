// Space that could be freed, for the rest of the server. Cleaning it is an action: storage_clean.
export { CATEGORIES, categoryOf, type Category } from "./categories.ts";
export { AppFinder, type InstalledApp } from "./apps.ts";
export type { Leftover } from "./leftovers.ts";
export { itemId, Storage, type ScanOptions, type StorageItem, type StorageOptions } from "./scan.ts";
export { surroundings } from "./surroundings.ts";
export { FolderWalker, type Walker } from "./walker.ts";
