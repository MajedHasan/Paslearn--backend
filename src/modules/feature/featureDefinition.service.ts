// src/modules/feature/featureDefinition.service.ts
import FeatureDefinitionModel from "./featureDefinition.model";
import { IFeatureDefinition } from "./featureDefinition.interface";

export async function createFeature(payload: Partial<IFeatureDefinition>): Promise<IFeatureDefinition> {
  const existing = await FeatureDefinitionModel.findOne({ key: payload.key });
  if (existing) throw new Error(`Feature "${payload.key}" already exists`);
  return FeatureDefinitionModel.create({ ...payload, isProtected: false });
}

export async function listFeatures(filter: Record<string, any> = {}): Promise<IFeatureDefinition[]> {
  return FeatureDefinitionModel.find(filter)
    .sort({ category: 1, sortOrder: 1, label: 1 })
    .lean() as unknown as IFeatureDefinition[];
}

export async function getFeature(id: string) {
  return FeatureDefinitionModel.findById(id).lean();
}

export async function getFeatureByKey(key: string) {
  return FeatureDefinitionModel.findOne({ key }).lean();
}

export async function updateFeature(id: string, payload: Partial<IFeatureDefinition>) {
  const feature = await FeatureDefinitionModel.findById(id);
  if (!feature) return null;

  if (payload.key && payload.key !== feature.key) {
    if (feature.isProtected) throw new Error("Cannot change key of a protected feature");
    const dup = await FeatureDefinitionModel.findOne({ key: payload.key, _id: { $ne: id } });
    if (dup) throw new Error(`Feature "${payload.key}" already exists`);
  }

  if (payload.type && payload.type !== feature.type && feature.isProtected) {
    throw new Error("Cannot change type of a protected feature");
  }

  Object.assign(feature, payload);
  await feature.save();
  return feature.toObject();
}

export async function deleteFeature(id: string) {
  const feature = await FeatureDefinitionModel.findById(id);
  if (!feature) return null;
  if (feature.isProtected) {
    throw new Error("Protected features cannot be deleted. Deactivate instead.");
  }
  await FeatureDefinitionModel.findByIdAndDelete(id);
  return feature.toObject();
}

export async function toggleFeature(id: string) {
  const feature = await FeatureDefinitionModel.findById(id);
  if (!feature) throw new Error("Feature not found");
  feature.isActive = !feature.isActive;
  await feature.save();
  return feature.toObject();
}