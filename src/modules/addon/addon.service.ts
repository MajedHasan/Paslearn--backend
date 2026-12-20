// src/modules/addon/addon.service.ts
import { AddonModel } from "./addon.model";
import { IAddon } from "./addon.interface";

export async function createAddon(payload: Partial<IAddon>): Promise<IAddon> {
  const existing = await AddonModel.findOne({ slug: payload.slug });
  if (existing) throw new Error(`Addon with slug "${payload.slug}" already exists`);
  return AddonModel.create({ ...payload, featureValues: payload.featureValues || {} });
}

export async function getAllAddons(filter: Record<string, any> = {}): Promise<IAddon[]> {
  return AddonModel.find(filter).sort({ sortOrder: 1, createdAt: -1 }).lean() as unknown as IAddon[];
}

export async function getActiveAddons(role?: string): Promise<IAddon[]> {
  const query: any = { isActive: true };
  if (role) query.applicableTo = { $in: ["all", role] };
  return AddonModel.find(query).sort({ sortOrder: 1 }).lean() as unknown as IAddon[];
}

export async function getAddonById(id: string) {
  return AddonModel.findById(id).lean();
}

export async function getAddonBySlug(slug: string) {
  return AddonModel.findOne({ slug }).lean();
}

export async function updateAddon(id: string, payload: Partial<IAddon>) {
  const addon = await AddonModel.findById(id);
  if (!addon) return null;

  if (payload.slug && payload.slug !== addon.slug) {
    const dup = await AddonModel.findOne({ slug: payload.slug, _id: { $ne: id } });
    if (dup) throw new Error(`Addon with slug "${payload.slug}" already exists`);
  }

  if (payload.featureValues) {
    addon.featureValues = { ...(addon.featureValues || {}), ...payload.featureValues };
  }

  const { featureValues, ...rest } = payload as any;
  Object.assign(addon, rest);
  await addon.save();
  return addon.toObject();
}

export async function deleteAddon(id: string) {
  return AddonModel.findByIdAndDelete(id).lean();
}

export async function toggleAddonActive(id: string) {
  const addon = await AddonModel.findById(id);
  if (!addon) throw new Error("Addon not found");
  addon.isActive = !addon.isActive;
  await addon.save();
  return addon.toObject();
}

/**
 * ⭐ Snapshot helper — called when a purchase happens
 */
export function buildAddonSnapshot(addon: IAddon) {
  return {
    addonId: String(addon._id),
    name: addon.name,
    slug: addon.slug,
    featureValues: { ...addon.featureValues },
    price: { ...addon.price },
    snapshotAt: new Date(),
  };
}