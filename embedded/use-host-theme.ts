import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

type Theme = "light" | "dark" | "system";

export function useHostTheme() {
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    let active = true;
    let received = false;
    const apply = (value: unknown) => {
      if (active && (value === "dark" || value === "light")) setTheme(value);
    };

    // Subscribe first. Never let a late startup snapshot undo a live change.
    const subscription = listen<string>("private-serve-theme", ({ payload }) => {
      received = true;
      apply(payload);
    });
    subscription.then(async () => {
      if (!active) return;
      const initial = await invoke<string>("private_serve_theme");
      if (!received) apply(initial);
    }).catch(() => console.warn("PrivateServe theme is unavailable"));

    return () => {
      active = false;
      subscription.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);

  return theme;
}
