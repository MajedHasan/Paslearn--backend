// src/modules/feature/featureDefinition.model.ts
import mongoose, { Schema } from "mongoose";
import { IFeatureDefinition } from "./featureDefinition.interface";

const FeatureDefinitionSchema = new Schema<IFeatureDefinition>(
  {
    key:          { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    label:        { type: String, required: true, trim: true },
    description:  { type: String, trim: true },
    type:         { type: String, enum: ["boolean", "number", "text"], required: true },
    defaultValue: { type: Schema.Types.Mixed, required: true },
    unit:         { type: String, trim: true },
    icon:         { type: String, trim: true },
    category: {
      type: String,
      enum: ["content", "website", "marketing", "storage", "ai", "advanced", "support", "custom"],
      default: "custom",
      index: true,
    },
    isActive:     { type: Boolean, default: true, index: true },
    isProtected:  { type: Boolean, default: false, index: true },
    sortOrder:    { type: Number, default: 0 },
    options:      { type: [String], default: [] },
    min:          { type: Number },
    max:          { type: Number },
  },
  { timestamps: true, versionKey: false }
);

FeatureDefinitionSchema.pre("validate", function (next) {
  if (this.type === "boolean" && typeof this.defaultValue !== "boolean") {
    return next(new Error("defaultValue must be boolean"));
  }
  if (this.type === "number" && typeof this.defaultValue !== "number") {
    return next(new Error("defaultValue must be number"));
  }
  if (this.type === "text" && typeof this.defaultValue !== "string") {
    return next(new Error("defaultValue must be string"));
  }
  next();
});

export default mongoose.model<IFeatureDefinition>("FeatureDefinition", FeatureDefinitionSchema);