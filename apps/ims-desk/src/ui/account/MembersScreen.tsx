// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * /settings/members (admin-only, behind RoleGate): the roster with role and
 * removal, the invite form, pending invites. An invite yields a link the
 * admin hands over — nothing is emailed (D-052: no mail rail is active).
 */
"use client";

import { authMode } from "@/auth/config";
import { accountStore } from "@/auth/store";
import type { Member, PendingInvite, Role, Session } from "@/store/types";
import { useCallback, useEffect, useState } from "react";
import { Field } from "./Field";

export function MembersScreen({
  session,
  reloadSession,
}: {
  session: Session;
  reloadSession: () => Promise<void>;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ email: string; link: string } | null>(null);

  const load = useCallback(async () => {
    const store = accountStore();
    const [m, i] = await Promise.all([store.listMembers(), store.listInvites()]);
    if (m.ok) setMembers(m.value);
    if (i.ok) setInvites(i.value);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function after(r: { ok: true } | { ok: false; message: string }) {
    setError(r.ok ? null : r.message);
    await load();
    await reloadSession();
  }

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const email = String(f.get("invite-email") ?? "").trim();
    const r = await accountStore().inviteMember(email, String(f.get("invite-role")) as Role);
    if (!r.ok) {
      setIssued(null);
      return after(r);
    }
    setIssued({
      email: email.toLowerCase(),
      link: `${window.location.origin}/signup?invite=${r.value.token}`,
    });
    form.reset();
    await after(r);
  }

  return (
    <>
      <h1 className="section-title">Members</h1>
      <p className="section-sub">
        {session.firm.name} · {members.length} {members.length === 1 ? "member" : "members"}. Admins
        manage members and billing; everyone reconciles.
      </p>

      {error && (
        <p className="form-error" role="alert" data-testid="members-error">
          {error}
        </p>
      )}

      <table className="roster" data-testid="roster">
        <thead>
          <tr>
            <th scope="col">Member</th>
            <th scope="col">Email</th>
            <th scope="col">Role</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.userId} data-testid={`member-${m.email}`}>
              <td>
                {m.name ?? m.email}
                {m.userId === session.member.userId && " (you)"}
              </td>
              <td className="mono">{m.email}</td>
              <td>
                <select
                  aria-label={`Role for ${m.email}`}
                  value={m.role}
                  onChange={async (e) =>
                    after(await accountStore().setMemberRole(m.userId, e.target.value as Role))
                  }
                >
                  <option value="admin">admin</option>
                  <option value="staff">staff</option>
                </select>
              </td>
              <td className="actions">
                <button
                  type="button"
                  className="btn-ghost danger"
                  onClick={async () => after(await accountStore().removeMember(m.userId))}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className="subhead">Invite a member</h2>
      <form onSubmit={invite} noValidate data-testid="invite-form">
        <div className="form-row">
          <Field id="invite-email" label="Email" type="email" autoComplete="off" required />
          <div className="field">
            <label htmlFor="invite-role">Role</label>
            <select id="invite-role" name="invite-role" defaultValue="staff">
              <option value="staff">staff</option>
              <option value="admin">admin</option>
            </select>
          </div>
          <button type="submit" className="btn-secondary">
            Create invite
          </button>
        </div>
      </form>

      {issued && (
        <div className="invite-link" data-testid="invite-issued">
          <label htmlFor="invite-link">Invite link for {issued.email}</label>
          <input
            id="invite-link"
            className="mono"
            readOnly
            value={issued.link}
            data-testid="invite-link"
            onFocus={(e) => e.currentTarget.select()}
          />
          <span className="hint">
            Nothing is emailed. Send this link yourself; it works once, for {issued.email}, for 7
            days.
            {authMode === "local" && " Local mode: open it in this browser."}
          </span>
        </div>
      )}

      {invites.length > 0 && (
        <>
          <h2 className="subhead subhead-gap">Pending invites</h2>
          <table className="roster" data-testid="pending-invites">
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <td className="mono">{i.email}</td>
                  <td>{i.role}</td>
                  <td className="actions">expires {i.expiresAt.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  );
}
