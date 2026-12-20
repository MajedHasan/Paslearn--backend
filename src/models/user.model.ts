import mongoose, { Schema, Document } from "mongoose";

export interface IUser extends Document {
  name: string;
  email: string;
  password: string;
  role: "student" | "teacher" | "admin";
  emailVerified: boolean;
  profileImageUrl?: string;
  country?: String,
  stripeCustomerId?: string;
}

const UserSchema = new Schema<IUser>(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, index: true },
    password: { type: String, required: true },
    role: {
      type: String,
      enum: ["student", "teacher", "admin"],
      default: "student",
    },
    emailVerified: { type: Boolean, default: false },
    profileImageUrl: { type: String },
    country: { type: String, uppercase: true, trim: true },
    stripeCustomerId: { type: String, index: true, sparse: true },
  },
  { timestamps: true }
);

export default mongoose.model<IUser>("User", UserSchema);
