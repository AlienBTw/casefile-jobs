"use client";

import { ScreenError, type ErrorPageProps } from "@/components/screen-error";

export default function GroupDetailError({ error, retry }: ErrorPageProps) {
  return (
    <ScreenError
      error={error}
      retry={retry}
      title="Couldn't load this resume group"
      elsewhere={{ href: "/groups", label: "Back to resume groups" }}
    />
  );
}
