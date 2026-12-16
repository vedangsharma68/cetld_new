import type { SignIn } from "@clerk/nextjs";
import type { ComponentProps } from "react";

export const legacyClerkAppearance = {
  variables: {
    colorPrimary: "#123b2e",
    fontFamily: "inherit",
    borderRadius: "0.625rem",
  },
  elements: {
    rootBox: { width: "100%" },
    cardBox: { width: "100%", boxShadow: "none" },
    card: {
      paddingInline: 0,
      paddingTop: "1rem",
      boxShadow: "none",
      background: "transparent",
    },
    header: { display: "none" },
    socialButtonsBlockButton: { minHeight: "43px" },
    formFieldInput: { minHeight: "45px" },
    formButtonPrimary: { minHeight: "47px" },
  },
} satisfies NonNullable<ComponentProps<typeof SignIn>["appearance"]>;
