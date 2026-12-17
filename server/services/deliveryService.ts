import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import nodemailer from 'nodemailer';
import { getStoragePaths } from '../db/database.ts';

export interface AuthorizedPhotoFile {
  id: string;
  filename: string;
  storagePath: string;
}

function resolvePhotoFilePath(storagePath: string): string | null {
  if (!storagePath) return null;
  if (storagePath.startsWith('/src/assets/')) {
    const candidate = path.resolve(process.cwd(), storagePath.slice(1));
    if (fs.existsSync(candidate)) return candidate;
    const distCandidate = path.resolve(process.cwd(), 'dist', storagePath.slice(1));
    if (fs.existsSync(distCandidate)) return distCandidate;
  }
  const { uploadsDir } = getStoragePaths();
  const resolved = path.resolve(storagePath);
  if (resolved.startsWith(uploadsDir + path.sep) && fs.existsSync(resolved)) {
    return resolved;
  }
  const byName = path.resolve(uploadsDir, path.basename(storagePath));
  if (byName.startsWith(uploadsDir + path.sep) && fs.existsSync(byName)) {
    return byName;
  }
  return null;
}

export async function buildAuthorizedZipArchive(
  photos: AuthorizedPhotoFile[],
  archiveLabel: string
): Promise<{ zipPath: string; fileSize: number; fileCount: number }> {
  const { zipsDir } = getStoragePaths();
  const zip = new JSZip();
  let added = 0;

  for (const photo of photos) {
    const resolved = resolvePhotoFilePath(photo.storagePath);
    if (resolved) {
      const data = fs.readFileSync(resolved);
      const safeName = `${String(added + 1).padStart(2, '0')}_${path.basename(photo.filename).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      zip.file(safeName, data);
      added++;
    }
  }

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const zipFilename = `${archiveLabel}_${crypto.randomUUID().slice(0, 8)}.zip`;
  const zipPath = path.join(zipsDir, zipFilename);
  fs.writeFileSync(zipPath, buffer);

  return {
    zipPath,
    fileSize: buffer.length,
    fileCount: added,
  };
}

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim());
}

export async function dispatchGalleryEmail(params: {
  recipientEmail: string;
  attendeeName: string;
  eventName: string;
  photoCount: number;
  zipPath: string;
  zipSize: number;
  downloadUrl: string;
}): Promise<{
  deliveryMode: 'smtp_live' | 'simulated_outbox';
  status: 'sent' | 'failed';
  messageId: string;
  subject: string;
  body: string;
  errorMessage?: string;
}> {
  const subject = `Your Personalized Wedding Photos — ${params.eventName}`;
  const sizeMb = (params.zipSize / (1024 * 1024)).toFixed(2);
  const attachZip = params.zipSize > 0 && params.zipSize <= 10 * 1024 * 1024;
  const body = [
    `Hello ${params.attendeeName},`,
    '',
    `Your verification for "${params.eventName}" succeeded and ${params.photoCount} matched wedding photograph(s) (${sizeMb} MB) are ready.`,
    attachZip
      ? 'Your personalized ZIP gallery is attached directly to this email.'
      : `Your gallery archive exceeds the direct attachment threshold. Download securely here (expires in 24 hours): ${params.downloadUrl}`,
    '',
    'With love,',
    'WedSnap AI',
  ].join('\n');

  if (!isSmtpConfigured()) {
    return {
      deliveryMode: 'simulated_outbox',
      status: 'sent',
      messageId: `sim_outbox_${crypto.randomUUID().slice(0, 12)}`,
      subject,
      body,
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });

    const info = await transporter.sendMail({
      from: process.env.SMTP_FROM || 'WedSnap AI <noreply@wedsnap.ai>',
      to: params.recipientEmail,
      subject,
      text: body,
      attachments: attachZip
        ? [{ filename: path.basename(params.zipPath), path: params.zipPath }]
        : [],
    });

    return {
      deliveryMode: 'smtp_live',
      status: 'sent',
      messageId: info.messageId,
      subject,
      body,
    };
  } catch (err) {
    return {
      deliveryMode: 'smtp_live',
      status: 'failed',
      messageId: '',
      subject,
      body,
      errorMessage: err instanceof Error ? err.message : 'SMTP dispatch error',
    };
  }
}

export async function dispatchOtpEmail(recipientEmail: string, otpCode: string, eventName: string): Promise<{
  deliveryMode: 'smtp_live' | 'simulated_outbox';
  sent: boolean;
}> {
  if (!isSmtpConfigured()) {
    return { deliveryMode: 'simulated_outbox', sent: true };
  }
  try {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM || 'WedSnap AI <noreply@wedsnap.ai>',
      to: recipientEmail,
      subject: `Your WedSnap AI Verification Code: ${otpCode}`,
      text: `Use code ${otpCode} to verify your email for ${eventName}. This code expires in 10 minutes.`,
    });
    return { deliveryMode: 'smtp_live', sent: true };
  } catch {
    return { deliveryMode: 'smtp_live', sent: false };
  }
}

export { resolvePhotoFilePath };
