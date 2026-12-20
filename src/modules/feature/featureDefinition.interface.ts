// src/modules/feature/featureDefinition.interface.ts
import { Document } from "mongoose";

export type FeatureType = "boolean" | "number" | "text";
export type FeatureCategory =
  | "content" | "website" | "marketing" | "storage"
  | "ai" | "advanced" | "support" | "custom";

export interface IFeatureDefinition extends Document {
  key: string;
  label: string;
  description?: string;
  type: FeatureType;
  defaultValue: boolean | number | string;
  unit?: string;
  icon?: string;
  category: FeatureCategory;
  isActive: boolean;
  isProtected: boolean;
  sortOrder: number;
  options?: string[];
  min?: number;
  max?: number;
  createdAt: Date;
  updatedAt: Date;
}