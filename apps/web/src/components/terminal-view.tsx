"use client";

import "@xterm/xterm/css/xterm.css";
import { MAX_INPUT } from "@dropslop/shared/limits";
import { useEffect, useRef } from "react";
import { splitInput, TerminalOutput } from "../terminal-output";
import type { WorkspaceSocket } from "../workspace-socket";
import { useReducedMotion } from "./hooks";

const FONT_SIZE = 14;
const MAX_COLS = 500;
const MAX_ROWS = 300;

/** The screen of one terminal. The terminal itself is in the workspace, and goes on without this. */
export function TerminalView({ socket, id, label, onLeave }: { socket: WorkspaceSocket; id: string; label: string; onLeave: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  const still = useReducedMotion();

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let stop: (() => void) | undefined;
    let isGone = false;
    void (async () => {
      const { fontFamily } = getComputedStyle(element);
      // It measures its letters once, so the font has to be there.
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        document.fonts.load(`${FONT_SIZE}px ${fontFamily}`).catch(() => {}),
      ]);
      if (isGone) return;

      const screen = new Terminal({
        fontFamily,
        fontSize: FONT_SIZE,
        scrollback: 5000,
        cursorBlink: !still,
        minimumContrastRatio: 4.5,
        theme: { background: "#000000", foreground: "#f4f4f4", cursor: "#f4f4f4", selectionBackground: "#5b5f73" },
        // What a program prints must not be able to send anyone to another page.
        linkHandler: { activate: () => {} },
      });
      screen.open(element);
      screen.textarea?.setAttribute("aria-label", label);

      const fit = new FitAddon();
      screen.loadAddon(fit);
      const resize = () => {
        const size = fit.proposeDimensions();
        if (!size || Number.isNaN(size.cols) || Number.isNaN(size.rows)) return; // Not visible
        screen.resize(Math.min(Math.max(size.cols, 2), MAX_COLS), Math.min(Math.max(size.rows, 1), MAX_ROWS));
      };
      resize();

      const terminal = { channel: "terminal", terminal: id } as const;
      const output = new TerminalOutput(
        (data, onShown) => screen.write(data, onShown),
        (offset) => socket.send({ ...terminal, type: "ack", offset }),
      );
      const attach = () => socket.send({ ...terminal, type: "attach", cols: screen.cols, rows: screen.rows, after: output.next });
      const ends = [
        socket.onChange(() => socket.state === "open" && attach()),
        socket.onMessage((message) => {
          if (message.channel !== "terminal" || !("terminal" in message) || message.terminal !== id) return;
          if (message.type === "attached") output.attached(message.live);
          if (message.type === "output") output.add(message);
        }),
      ];
      screen.onData((text) => {
        if (output.isReplay) return;
        for (const data of splitInput(text, MAX_INPUT)) socket.send({ ...terminal, type: "input", data });
      });
      screen.onResize(({ cols, rows }) => socket.send({ ...terminal, type: "resize", cols, rows }));
      // A terminal takes every key, also Tab. Without this, nobody could get out of it with a keyboard.
      screen.attachCustomKeyEventHandler((event) => {
        if (!event.ctrlKey || event.key !== "F6") return true;
        if (event.type === "keydown") leave.current();
        event.preventDefault();
        return false;
      });
      const observer = new ResizeObserver(resize);
      observer.observe(element);
      attach();
      screen.focus();

      stop = () => {
        observer.disconnect();
        for (const end of ends) end();
        socket.send({ ...terminal, type: "detach" });
        screen.dispose();
      };
    })();
    return () => {
      isGone = true;
      stop?.();
    };
  }, [socket, id, label, still]);

  return <div ref={box} className="screen" data-lenis-prevent />;
}
