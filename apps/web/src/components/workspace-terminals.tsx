"use client";

import type { TerminalInfo } from "@dropslop/shared";
import { MAX_TERMINALS } from "@dropslop/shared/limits";
import { useRouter } from "next/navigation";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { gatewayUrl, WorkspaceSocket } from "../workspace-socket";
import { TerminalView } from "./terminal-view";

/** Until the real size is known, a moment after it has started. */
const SIZE = { cols: 80, rows: 24 };
const STATES = { connecting: "Connecting", open: "Connected", lost: "Connection lost. Trying again." };

/** The terminals of a running workspace. They belong to the workspace, so they are still there after a reload. */
export function WorkspaceTerminals({ id, gateway }: { id: string; gateway: string[] }) {
  const router = useRouter();
  const [socket, setSocket] = useState<WorkspaceSocket | null>(null);
  const [state, setState] = useState<WorkspaceSocket["state"]>("connecting");
  const [terminals, setTerminals] = useState<TerminalInfo[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const storageKey = `terminal:${id}`;

  useEffect(() => {
    const socket = new WorkspaceSocket(gatewayUrl(gateway, location.hostname, id));
    let isFirst = true;
    socket.onChange(() => {
      setState(socket.state);
      // Signed out, deleted or asleep: the page finds out which, and shows that instead.
      if (socket.state === "lost") router.refresh();
    });
    socket.onMessage((message) => {
      if (message.channel === "events" && message.type === "terminals") {
        setTerminals(message.terminals);
        if (isFirst && message.terminals.length === 0) socket.send({ channel: "terminal", type: "open", id: 0, ...SIZE });
        isFirst = false;
      } else if (message.type === "opened") {
        setProblem(null);
        setChosen(message.terminal);
      } else if (message.channel === "terminal" && message.type === "failed") {
        setProblem(message.problem === "too-many" ? `There can be ${MAX_TERMINALS} terminals at most.` : "The terminal could not be started. Try again.");
      }
    });
    setChosen(sessionStorage.getItem(storageKey));
    setSocket(socket);
    socket.open();
    const retry = () => document.visibilityState === "visible" && socket.retry();
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
      socket.close();
    };
    // The list of addresses is a new object whenever the page gets new data.
  }, [gateway.join(), id, router, storageKey]);

  const selected = terminals?.find((terminal) => terminal.id === chosen) ?? terminals?.[0];
  useEffect(() => {
    if (selected) sessionStorage.setItem(storageKey, selected.id);
  }, [selected?.id, storageKey]);

  const nameOf = ({ number }: TerminalInfo) => `Terminal ${number}`;
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step || !terminals || !selected) return;
    event.preventDefault();
    const next = terminals.at((terminals.indexOf(selected) + step) % terminals.length);
    if (next) setChosen(next.id);
  };
  const isOpen = state === "open";

  return (
    <div className="terminals">
      <div className="tools">
        <div ref={tabs} role="tablist" aria-label="Terminals" className="tabs" onKeyDown={onKeyDown}>
          {terminals?.map((terminal) => (
            <button
              key={terminal.id}
              type="button"
              role="tab"
              id={`tab-${terminal.id}`}
              aria-selected={terminal === selected}
              aria-controls="terminal"
              tabIndex={terminal === selected ? 0 : -1}
              onClick={() => setChosen(terminal.id)}
            >
              {nameOf(terminal)}
              {terminal.exitCode !== null && <span className="faint"> Ended</span>}
            </button>
          ))}
        </div>
        <div className="buttons">
          <button
            type="button"
            className="button"
            disabled={!isOpen || !terminals || terminals.length >= MAX_TERMINALS}
            onClick={() => socket?.send({ channel: "terminal", type: "open", id: 0, ...SIZE })}
          >
            New terminal
          </button>
          <button
            type="button"
            className="button"
            disabled={!isOpen || !selected}
            onClick={() => selected && socket?.send({ channel: "terminal", type: "close", terminal: selected.id })}
          >
            {selected ? `Close ${nameOf(selected).toLowerCase()}` : "Close terminal"}
          </button>
        </div>
      </div>
      <div id="terminal" className="frame" role="tabpanel" aria-labelledby={selected && `tab-${selected.id}`}>
        {socket && selected && (
          <TerminalView
            key={selected.id}
            socket={socket}
            id={selected.id}
            label={nameOf(selected)}
            onLeave={() => tabs.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus()}
          />
        )}
        {terminals?.length === 0 && <p className="label faint none">No terminal is open.</p>}
      </div>
      <p className="label faint hints">
        <span role="status">{STATES[state]}</span>
        {selected && selected.exitCode !== null && <span>Ended with exit code {selected.exitCode}</span>}
        <span>Ctrl + F6 leaves the terminal</span>
      </p>
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}
