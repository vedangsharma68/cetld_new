"use client";

import { useEffect, useRef, useState } from "react";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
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
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState("");
  const [review, setReview] = useState<InvoicePhotoReview | null>(null);
  const [error, setError] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const [reading, setReading] = useState(false);
  const [readingStopped, setReadingStopped] = useState(false);

  useEffect(() => () => active.current?.abort(), []);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [photo, preview],
  );

  async function readFile(file: File) {
    const controller = new AbortController();
    active.current = controller;
    setReadingStopped(false);
    setReading(true);
    onReading(true);
    setError("");
    setReview(null);
    try {
      const review = await invoicesApi.reviewPhoto(
        workspaceId,
        file,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      onReview(review);
      setReview(review);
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
    if (
      file &&
      (!webInvoiceFileExtension(file.type) ||
        !file.size ||
        file.size > 10 * 1024 * 1024)
    ) {
      setSelectionError("Choose a PDF, JPEG, PNG, or WebP file up to 10 MB.");
      return;
    }
    active.current?.abort();
    active.current = null;
    setReading(false);
    setReadingStopped(false);
    onReading(false);
    setReview(null);
    setError("");
    setSelectionError("");
    onPhoto(file);
    setPreview(file ? URL.createObjectURL(file) : "");
    if (file && file.size <= invoicePhotoReviewLimit) void readFile(file);
  }

  const isPdf = photo?.type === "application/pdf";
  const filled = review
    ? Object.values(review).filter((value) => value !== null).length
    : 0;

  return (
    <fieldset
      disabled={disabled}
      className="invoice-upload"
      aria-label="Invoice attachment"
      onDragEnter={(event) => {
        if (disabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        dragDepth.current++;
        setDragging(true);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (disabled) return;
        const files = event.dataTransfer.files;
        if (files.length === 1) selectFile(files[0]!);
        else if (files.length > 1)
          setSelectionError("Drop one invoice file at a time.");
      }}
    >
      <input
        ref={fileInput}
        type="file"
        hidden
        aria-label="Invoice file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) selectFile(file);
          event.target.value = "";
        }}
      />

      {photo ? (
        <div className={`invoice-upload-file${dragging ? " is-dragging" : ""}`}>
          <div className="invoice-upload-summary">
            {!isPdf && preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                className="invoice-upload-thumbnail"
                src={preview}
                alt="Original invoice photo"
              />
            ) : (
              <span className="dropzone-icon">
                <LegacyIcon name="invoice" />
              </span>
            )}
            <div className="invoice-upload-name">
              <strong>{photo.name}</strong>
              <small>
                {isPdf ? "PDF" : "Image"} ·{" "}
                {photo.size < 1024 * 1024
                  ? `${Math.max(1, Math.round(photo.size / 1024))} KB`
                  : `${(photo.size / (1024 * 1024)).toFixed(1)} MB`}
              </small>
            </div>
          </div>
          <div className="invoice-upload-actions">
            {preview && (
              <a
                className="btn ghost small"
                href={preview}
                target="_blank"
                rel="noopener noreferrer"
              >
                {isPdf ? "Open original PDF" : "View image"}
              </a>
            )}
            <button
              type="button"
              className="btn ghost small"
              onClick={() => fileInput.current?.click()}
            >
              Replace
            </button>
            <button
              type="button"
              className="btn ghost small"
              onClick={() => selectFile(null)}
            >
              Remove file
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className={`invoice-dropzone${dragging ? " is-dragging" : ""}`}
          onClick={() => fileInput.current?.click()}
        >
          <span className="dropzone-icon">
            <LegacyIcon name="invoice" />
          </span>
          <span>
            <strong>Choose an invoice file</strong>
            <small>Or drop a PDF, JPEG, PNG, or WebP here</small>
          </span>
        </button>
      )}

      {!photo && (
        <p className="invoice-upload-help">
          Attach up to 10 MB. Automatic reading supports files up to 3 MB.
        </p>
      )}
      {reading && (
        <div className="invoice-upload-status" role="status">
          <LegacyIcon name="refresh" />
          <span>
            <strong>Reading invoice…</strong>
            <small>You can keep editing while it reads.</small>
          </span>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              active.current?.abort();
              active.current = null;
              setReading(false);
              onReading(false);
              setReadingStopped(true);
            }}
          >
            Stop reading
          </button>
        </div>
      )}
      {photo && readingStopped && (
        <p className="invoice-upload-help" role="status">
          Reading stopped. Enter the details manually.
        </p>
      )}
      {photo && review && (
        <div className="invoice-upload-status" role="status">
          <LegacyIcon name={filled >= 3 ? "check" : "info"} />
          <span>
            <strong>
              {filled
                ? `${filled} ${filled === 1 ? "detail found" : "details found"}`
                : "Enter the details manually"}
            </strong>
            <small>
              {filled
                ? "Verify the suggested fields against the original before saving."
                : "No fields could be read from this file."}
            </small>
            {review.amount === null && (
              <small>Enter the total from the original.</small>
            )}
            {review.currency === null && (
              <small>
                Currency wasn’t read. Confirm the selected currency.
              </small>
            )}
          </span>
        </div>
      )}
      {photo && photo.size > invoicePhotoReviewLimit && (
        <p className="invoice-upload-help" role="status">
          This file can be attached. Enter its details manually because it
          exceeds the 3 MB reading limit.
        </p>
      )}
      {selectionError && (
        <div className="invoice-upload-status" role="alert">
          <LegacyIcon name="info" />
          <span>{selectionError}</span>
        </div>
      )}
      {photo && error && (
        <div className="invoice-upload-status" role="alert">
          <LegacyIcon name="info" />
          <span>{error}</span>
          {photo && !reading && photo.size <= invoicePhotoReviewLimit && (
            <button
              type="button"
              className="btn ghost small"
              onClick={() => void readFile(photo)}
            >
              Retry reading
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}
