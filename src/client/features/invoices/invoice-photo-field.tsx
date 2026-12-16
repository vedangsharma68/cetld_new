"use client";

import { useEffect, useRef, useState } from "react";
import { invoicesApi } from "@/client/api/invoices.api";
import { toUserMessage } from "@/client/lib/errors";
import { webInvoiceFileExtension } from "@/shared/invoice-file-types";
import {
  invoicePhotoReviewLimit,
  type InvoicePhotoReview,
} from "@/shared/schemas/invoice-photo-review.schema";

export function InvoicePhotoField({
  workspaceId,
  photo,
  disabled,
  onPhoto,
  onReview,
  onReading,
}: {
  workspaceId: string;
  photo: File | null;
  disabled: boolean;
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
  }, [photo]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  async function readFile(file: File) {
    const controller = new AbortController();
    active.current = controller;
    setReading(true);
    onReading(true);
    setError("");
    setMessage("");
    try {
      const review = await invoicesApi.reviewPhoto(
        workspaceId,
        file,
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
      if (active.current === controller) {
        active.current = null;
        setReading(false);
        onReading(false);
      }
    }
  }

  function selectFile(file: File | null) {
    active.current?.abort();
    active.current = null;
    setReading(false);
    onReading(false);
    setMessage("");
    setError("");
    if (
      file &&
      (!webInvoiceFileExtension(file.type) ||
        !file.size ||
        file.size > 10 * 1024 * 1024)
    ) {
      if (fileInput.current) fileInput.current.value = "";
      onPhoto(null);
      setPreview("");
      setError("Choose a PDF, JPEG, PNG, or WebP file up to 10 MB.");
      return;
    }

    onPhoto(file);
    setPreview(file ? URL.createObjectURL(file) : "");
    if (file && file.size <= invoicePhotoReviewLimit) void readFile(file);
  }

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3 md:col-span-3">
      <legend className="text-sm font-medium">Invoice file</legend>
      <input
        ref={fileInput}
        type="file"
        className="max-w-full"
        aria-label="Invoice file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        onChange={(event) => selectFile(event.target.files?.[0] ?? null)}
      />
      {photo &&
        preview &&
        (photo.type === "application/pdf" ? (
          <a
            href={preview}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            Open original PDF
          </a>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview}
            alt="Original invoice photo"
            className="max-h-72 w-auto max-w-full rounded border object-contain"
          />
        ))}
      {photo && (
        <div className="flex flex-wrap items-center gap-3">
          {reading && <p role="status">Reading invoice…</p>}
          {error && !reading && (
            <button
              type="button"
              className="cetld-primary-action"
              onClick={() => void readFile(photo)}
            >
              Retry reading
            </button>
          )}
          <button
            type="button"
            className="underline"
            onClick={() => selectFile(null)}
          >
            Remove file
          </button>
        </div>
      )}
      {photo && photo.size > invoicePhotoReviewLimit && (
        <p>
          Automatic reading supports files up to 3 MB. Enter the details
          manually.
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
