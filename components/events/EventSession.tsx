"use client";

import { useEffect } from "react";
import { tabState } from "@/lib/events/client";

/**
 * Notes how this tab arrived, once, as it lands (lib/events/client.ts): later
 * pages of the same tab would only see the site itself as their referrer.
 * Renders nothing.
 */
export function EventSession() {
  useEffect(() => {
    tabState();
  }, []);
  return null;
}
