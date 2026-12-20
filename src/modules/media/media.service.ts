// src/modules/media/media.service.ts
import { Types } from "mongoose";
import MediaModel from "./media.model";
import { IMedia, MediaVisibility } from "./media.interface";
import { getStorageDriver } from "../../storage/storage.factory";
import { checkCumulativeQuota } from "../usage/usageMeter.service";
import { AppError } from "../../utils/appError";

export interface UploadFileInput {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  size: number;
  userId: string;
  folder?: string;
  parentFolderId?: string | null;
  visibility?: MediaVisibility;
  metadata?: Record<string, any>;
  /** ⭐ Internal use — skip quota checks (e.g. transcoder creating renditions) */
  skipQuota?: boolean;
}

export class MediaService {
  async upload(input: UploadFileInput): Promise<IMedia> {
    const {
      buffer,
      originalName,
      mimeType,
      size,
      userId,
      folder = "",
      parentFolderId = null,
      visibility = "public",
      metadata = {},
      skipQuota = false,
    } = input;

    // ⭐ QUOTA ENFORCEMENT — skipped for internal calls (renditions, etc.)
    if (!skipQuota) {
      const incomingMB = Math.ceil(size / (1024 * 1024));

      // 1) Total storage quota
      const storageAgg = await MediaModel.aggregate([
        { $match: { user: new Types.ObjectId(userId) } },
        { $group: { _id: null, totalBytes: { $sum: "$size" } } },
      ]);
      const currentMB = Math.ceil((storageAgg[0]?.totalBytes || 0) / (1024 * 1024));
      const storageCheck = await checkCumulativeQuota(
        userId,
        "max_storage_mb",
        currentMB + incomingMB
      );
      if (!storageCheck.allowed) {
        throw new AppError(
          `Storage limit reached: ${currentMB}MB used of ${storageCheck.limit}MB. Delete old files or upgrade to add more.`,
          403
        );
      }

      // 2) Per-file video size
      if (mimeType?.startsWith("video/")) {
        const videoCheck = await checkCumulativeQuota(
          userId,
          "max_video_upload_mb",
          incomingMB
        );
        if (!videoCheck.allowed) {
          throw new AppError(
            `Video too large: ${incomingMB}MB exceeds your ${videoCheck.limit}MB per-file limit.`,
            413
          );
        }
      }
    }

    const driver = getStorageDriver();
    const extension = originalName.split(".").pop() || "";
    const fileName = `${Date.now()}-${originalName}`;

    const uploadResult = await driver.upload(buffer, {
      folder,
      fileName,
      mimeType,
      isPublic: visibility === "public",
    });

    const media = await MediaModel.create({
      user: new Types.ObjectId(userId),
      folder,
      name: originalName,
      parentFolderId: parentFolderId ? new Types.ObjectId(parentFolderId) : null,
      isFolder: false,
      key: uploadResult.key,
      url: uploadResult.url,
      originalName,
      mimeType,
      size,
      extension,
      status: "ready",
      visibility,
      storageDriver: uploadResult.driver,
      metadata,
    });

    return media.toObject();
  }

  async createFolder({
    userId,
    name,
    parentFolderId = null,
  }: {
    userId: string;
    name: string;
    parentFolderId?: string | null;
  }): Promise<IMedia> {
    const folder = await MediaModel.create({
      user: new Types.ObjectId(userId),
      name,
      parentFolderId: parentFolderId ? new Types.ObjectId(parentFolderId) : null,
      isFolder: true,
      size: 0,
      status: "ready",
      visibility: "public",
    });
    return folder.toObject();
  }

  async list({
    userId,
    parentFolderId = null,
    search,
    page = 1,
    limit = 100,
    includeFiles = true,
    includeFolders = true,
  }: {
    userId?: string;
    parentFolderId?: string | null;
    search?: string;
    page?: number;
    limit?: number;
    includeFiles?: boolean;
    includeFolders?: boolean;
  }) {
    const filter: any = { user: userId };
    filter.parentFolderId = parentFolderId ? new Types.ObjectId(parentFolderId) : null;
    if (!includeFiles) filter.isFolder = true;
    if (!includeFolders) filter.isFolder = false;
    if (search) filter.name = { $regex: search, $options: "i" };

    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      MediaModel.find(filter).sort({ isFolder: -1, name: 1 }).skip(skip).limit(limit).lean(),
      MediaModel.countDocuments(filter),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getById(id: string) {
    return MediaModel.findById(id).lean();
  }

  async getPresignedUrl(id: string, expiresIn = 3600) {
    const media = await MediaModel.findById(id);
    if (!media || media.isFolder) throw new AppError("Not a file", 404);
    if (media.visibility === "public" && media.url) return media.url;

    const driver = getStorageDriver();
    if (driver.name !== media.storageDriver) throw new AppError("Storage driver mismatch", 500);
    return driver.getSignedUrl(media.key!, expiresIn);
  }

  async delete(id: string) {
    const media = await MediaModel.findById(id);
    if (!media) throw new AppError("Not found", 404);

    if (media.isFolder) {
      const children = await MediaModel.find({ parentFolderId: media._id }).lean();
      for (const child of children) {
        await this.delete(child._id.toString());
      }
    } else if (media.key) {
      const driver = getStorageDriver();
      if (driver.name === media.storageDriver) {
        await driver.delete(media.key);
      }
    }

    await MediaModel.deleteOne({ _id: id });
    return { success: true };
  }
}

export const mediaService = new MediaService();