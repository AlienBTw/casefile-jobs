"use client";

import { ScreenError, type ErrorPageProps } from "@/components/screen-error";

export default function GroupsError({ error, retry }: ErrorPageProps) {
  return <ScreenError error={error} retry={retry} title="Couldn't load resume groups" />;
}
