"use client";

import { useEffect, useRef, useState } from "react";
import { invoicesApi } from "@/client/api/invoices.api";
import { toUserMessage } from "@/client/lib/errors";
import {
  invoicePhotoReviewLimit,
  type InvoicePhotoReview,
} from "@/shared/schemas/invoice-photo-review.schema";

export function InvoicePhotoField({
  workspaceId,
  photo,
  onPhoto,
  onReview,
  onReading,
}: {
  workspaceId: string;
  photo: File | null;
  onPhoto: (photo: File | null) => void;
  onReview: (review: InvoicePhotoReview) => void;
  onReading: (reading: boolean) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!photo && fileInput.current) fileInput.current.value = "";
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [photo, preview]);

  async function readPhoto() {
    if (!photo || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setReading(true);
    onReading(true);
    setError("");
    setMessage("");
    try {
      const review = await invoicesApi.reviewPhoto(
        workspaceId,
        photo,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      onReview(review);
      const customer = review.customerName
        ? `Printed customer: ${review.customerName}. `
        : "";
      const amount =
        review.amount === null ? "Enter the amount from the original. " : "";
      setMessage(
        `${customer}${amount}Verify the suggested fields against the original before saving.`,
      );
    } catch (failure) {
      if (!controller.signal.aborted) setError(toUserMessage(failure));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) {
        setReading(false);
        onReading(false);
      }
    }
  }

  return (
    <fieldset className="min-w-0 space-y-3 md:col-span-3">
      <legend className="text-sm font-medium">Invoice photo</legend>
      <input
        ref={fileInput}
        type="file"
        className="max-w-full"
        aria-label="Invoice photo"
        accept="image/jpeg,image/png,image/webp"
        disabled={reading}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          setMessage("");
          setError("");
          if (
            file &&
            (!["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
              !file.size ||
              file.size > 10 * 1024 * 1024)
          ) {
            event.target.value = "";
            onPhoto(null);
            setPreview("");
            setError("Choose a JPEG, PNG, or WebP image up to 10 MB.");
            return;
          }
          onPhoto(file);
          setPreview(file ? URL.createObjectURL(file) : "");
        }}
      />
      {photo && preview && (
        // A local object URL keeps the original available for side-by-side review.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={preview}
          alt="Original invoice photo"
          className="max-h-72 w-auto max-w-full rounded border object-contain"
        />
      )}
      {photo && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="cetld-primary-action"
            onClick={() => void readPhoto()}
            disabled={reading || photo.size > invoicePhotoReviewLimit}
          >
            {reading ? "Reading photo…" : "Read photo"}
          </button>
          <button
            type="button"
            className="underline"
            onClick={() => {
              active.current?.abort();
              setReading(false);
              onReading(false);
              setMessage("");
              setError("");
              onPhoto(null);
              setPreview("");
              if (fileInput.current) fileInput.current.value = "";
            }}
          >
            Remove photo
          </button>
        </div>
      )}
      {photo && photo.size > invoicePhotoReviewLimit && (
        <p>
          Enter the details manually. Photo reading supports images up to 3 MB.
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
