import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Button } from "../primitives/Button";
import { Chip } from "../primitives/Chip";
import { Dialog } from "../primitives/Dialog";
import { Input } from "../primitives/Input";
import { Select } from "../primitives/Select";
import { Textarea } from "../primitives/Textarea";
import { PermissionsGrid, type GridAction, type GridPermission } from "../inputs/PermissionsGrid";
import { RoleTreeView, type RoleTreeNode } from "../inputs/RoleTreeView";
import { RuleEditor } from "../inputs/RuleEditor";
import styles from "./RolesAdminView.module.css";

export interface PolicyAdminItem {
  _id: string;
  roleId: string;
  name: string;
  slug: string;
  isSystem: boolean;
  description?: string;
}

export interface RolesAdminViewProps {
  roles?: RoleTreeNode[];
  policies?: PolicyAdminItem[];
  collections?: string[];
  permissions?: GridPermission[];
  loading?: boolean;
  error?: string | null;
  initialRoleId?: string;
  initialPolicyId?: string;
  onCreateRole?: (args: {
    name: string;
    slug: string;
    description?: string;
    parentId?: string;
  }) => Promise<void> | void;
  onDeleteRole?: (role: RoleTreeNode) => Promise<void> | void;
  onCreatePolicy?: (args: {
    roleId: string;
    name: string;
    slug: string;
    description?: string;
  }) => Promise<void> | void;
  onDeletePolicy?: (policy: PolicyAdminItem) => Promise<void> | void;
  onSavePermission?: (args: {
    permissionId?: string;
    policyId: string;
    collection: string;
    action: GridAction;
    rule: unknown;
    fields: ReadonlyArray<string>;
  }) => Promise<void> | void;
  onDeletePermission?: (permissionId: string) => Promise<void> | void;
}

interface CellEditorState {
  collection: string;
  action: GridAction;
  permissionId?: string;
  initialRule: unknown;
  initialFields?: ReadonlyArray<string>;
}

const DEFAULT_ROLES: RoleTreeNode[] = [
  { _id: "role-admin", slug: "admin", name: "Admin", isSystem: true },
  { _id: "role-user", slug: "user", name: "User", isSystem: true },
  { _id: "role-viewer", slug: "viewer", name: "Viewer", isSystem: true },
  { _id: "role-ai-tutor", slug: "ai-tutor", name: "AI Tutor", isSystem: true },
];

const DEFAULT_POLICIES: PolicyAdminItem[] = [
  { _id: "policy-admin-full", roleId: "role-admin", name: "Admin — Full Access", slug: "admin-full", isSystem: true },
  { _id: "policy-user-self", roleId: "role-user", name: "User — Self-Owned", slug: "user-self", isSystem: true },
  { _id: "policy-public-read", roleId: "role-viewer", name: "Public — Read Published", slug: "public-read-published", isSystem: true },
  { _id: "policy-ai-author", roleId: "role-ai-tutor", name: "AI Tutor — Authoring", slug: "ai-tutor-author", isSystem: true },
];

export function RolesAdminView({
  roles = DEFAULT_ROLES,
  policies = DEFAULT_POLICIES,
  collections = ["nodes", "profiles", "connections", "discussionParticipants"],
  permissions = [
    { _id: "permission-nodes-read", policyId: "policy-admin-full", collection: "nodes", action: "read", permissionRule: {} },
    { _id: "permission-profiles-read", policyId: "policy-admin-full", collection: "profiles", action: "read", permissionRule: {} },
  ],
  loading = false,
  error = null,
  initialRoleId,
  initialPolicyId,
  onCreateRole,
  onDeleteRole,
  onCreatePolicy,
  onDeletePolicy,
  onSavePermission,
  onDeletePermission,
}: RolesAdminViewProps) {
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(
    initialRoleId ?? roles[0]?._id ?? null,
  );
  const policiesForSelectedRole = useMemo(
    () => policies.filter((p) => p.roleId === selectedRoleId),
    [policies, selectedRoleId],
  );
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(
    initialPolicyId ?? policiesForSelectedRole[0]?._id ?? null,
  );
  const [cellEditor, setCellEditor] = useState<CellEditorState | null>(null);
  const [cellError, setCellError] = useState<string | null>(null);
  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [createPolicyOpen, setCreatePolicyOpen] = useState(false);

  useEffect(() => {
    if (!selectedRoleId || !roles.some((role) => role._id === selectedRoleId)) {
      setSelectedRoleId(roles[0]?._id ?? null);
    }
  }, [roles, selectedRoleId]);

  useEffect(() => {
    if (
      !selectedPolicyId ||
      !policiesForSelectedRole.some((policy) => policy._id === selectedPolicyId)
    ) {
      setSelectedPolicyId(policiesForSelectedRole[0]?._id ?? null);
    }
  }, [policiesForSelectedRole, selectedPolicyId]);

  const selectedRole = roles.find((r) => r._id === selectedRoleId) ?? null;
  const selectedPolicy = policies.find((p) => p._id === selectedPolicyId) ?? null;
  const selectedPermissions = permissions.filter(
    (permission) =>
      permission.policyId == null || permission.policyId === selectedPolicyId,
  );

  async function handleDeleteRole() {
    if (!selectedRole || selectedRole.isSystem || !onDeleteRole) return;
    await onDeleteRole(selectedRole);
    setSelectedRoleId(null);
    setSelectedPolicyId(null);
  }

  async function handleDeletePolicy() {
    if (!selectedPolicy || selectedPolicy.isSystem || !onDeletePolicy) return;
    await onDeletePolicy(selectedPolicy);
    setSelectedPolicyId(null);
  }

  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>Roles &amp; permissions</h1>
          <p className={styles.subtitle}>Configure roles, policies, and the permission matrix</p>
        </div>
        {error ? <div className={styles.error}>{error}</div> : null}
      </header>

      <div className={styles.panes}>
        <section className={styles.paneRoles}>
          <div className={styles.paneHeader}>
            <h2 className={styles.paneTitle}>Roles</h2>
            <Button
              kind="primary"
              small
              disabled={!onCreateRole}
              onClick={() => setCreateRoleOpen(true)}
            >
              New Role
            </Button>
          </div>
          {loading ? (
            <div className={styles.empty}>Loading roles…</div>
          ) : (
            <RoleTreeView
              roles={roles}
              selectedRoleId={selectedRoleId}
              onSelect={(id) => {
                setSelectedRoleId(id);
                const firstPol = policies.find((p) => p.roleId === id);
                setSelectedPolicyId(firstPol?._id ?? null);
              }}
            />
          )}
          {selectedRole && !selectedRole.isSystem ? (
            <div className={styles.paneFooter}>
              <Button
                kind="danger"
                outlined
                small
                disabled={!onDeleteRole}
                onClick={() => void handleDeleteRole()}
              >
                Delete Role
              </Button>
            </div>
          ) : null}
        </section>

        <section className={styles.panePolicies}>
          <div className={styles.paneHeader}>
            <h2 className={styles.paneTitle}>Policies</h2>
            <Button
              kind="primary"
              small
              disabled={!selectedRole || !onCreatePolicy}
              onClick={() => setCreatePolicyOpen(true)}
            >
              New Policy
            </Button>
          </div>
          {!selectedRole ? (
            <div className={styles.empty}>Select a role to view its policies.</div>
          ) : policiesForSelectedRole.length === 0 ? (
            <div className={styles.empty}>No policies attached</div>
          ) : (
            <ul className={styles.policyList}>
              {policiesForSelectedRole.map((p) => {
                const isSelected = p._id === selectedPolicyId;
                return (
                  <li key={p._id}>
                    <button
                      type="button"
                      className={[
                        styles.policyRow,
                        isSelected ? styles.policyRowSelected : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={() => setSelectedPolicyId(p._id)}
                    >
                      <span className={styles.policyName}>{p.name}</span>
                      <span className={styles.policySlug}>{p.slug}</span>
                      {p.isSystem ? (
                        <Chip label="System" tone="neutral" small outlined />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {selectedPolicy && !selectedPolicy.isSystem ? (
            <div className={styles.paneFooter}>
              <Button
                kind="danger"
                outlined
                small
                disabled={!onDeletePolicy}
                onClick={() => void handleDeletePolicy()}
              >
                Delete Policy
              </Button>
            </div>
          ) : null}
        </section>

        <section className={styles.panePermissions}>
          <div className={styles.paneHeader}>
            <h2 className={styles.paneTitle}>Permissions</h2>
          </div>
          {!selectedPolicy ? (
            <div className={styles.empty}>Select a policy to edit its permissions.</div>
          ) : (
            <PermissionsGrid
              collections={collections}
              permissions={selectedPermissions}
              onCellClick={
                onSavePermission
                  ? ({ collection, action, existing }) => {
                      setCellEditor({
                        collection,
                        action,
                        permissionId: existing?._id,
                        initialRule: existing?.permissionRule ?? {},
                      });
                      setCellError(null);
                    }
                  : undefined
              }
            />
          )}
        </section>
      </div>

      <Dialog
        open={cellEditor !== null}
        onOpenChange={(o) => (o ? null : setCellEditor(null))}
        maxWidth="640px"
      >
        {cellEditor ? (
          <div className={styles.cellEditor}>
            <h2 className={styles.cellTitle}>
              {cellEditor.collection} → {cellEditor.action}
            </h2>
            <p className={styles.cellHelp}>
              Use {} for unconditional access or provide a FilterRule AST.
            </p>
            <RuleEditor
              initialRule={cellEditor.initialRule}
              initialFields={cellEditor.initialFields}
              onSave={async ({ rule, fields }) => {
                if (!selectedPolicyId || !onSavePermission) return;
                setCellError(null);
                try {
                  await onSavePermission({
                    permissionId: cellEditor.permissionId,
                    policyId: selectedPolicyId,
                    collection: cellEditor.collection,
                    action: cellEditor.action,
                    rule,
                    fields,
                  });
                  setCellEditor(null);
                } catch (saveError) {
                  setCellError(
                    saveError instanceof Error
                      ? saveError.message
                      : String(saveError),
                  );
                }
              }}
              onCancel={() => setCellEditor(null)}
              onDelete={
                cellEditor.permissionId && onDeletePermission
                  ? async () => {
                      await onDeletePermission(cellEditor.permissionId!);
                      setCellEditor(null);
                    }
                  : undefined
              }
              serverError={cellError}
            />
          </div>
        ) : null}
      </Dialog>

      <CreateRoleDialog
        open={createRoleOpen}
        roles={roles}
        onClose={() => setCreateRoleOpen(false)}
        onCreate={async (args) => {
          if (!onCreateRole) return;
          await onCreateRole(args);
          setCreateRoleOpen(false);
        }}
      />

      <CreatePolicyDialog
        open={createPolicyOpen}
        onClose={() => setCreatePolicyOpen(false)}
        onCreate={async (args) => {
          if (!selectedRoleId || !onCreatePolicy) return;
          await onCreatePolicy({ ...args, roleId: selectedRoleId });
          setCreatePolicyOpen(false);
        }}
      />
    </div>
  );
}

interface CreateRoleDialogProps {
  open: boolean;
  roles: RoleTreeNode[];
  onClose: () => void;
  onCreate: (args: {
    name: string;
    slug: string;
    description?: string;
    parentId?: string;
  }) => Promise<void>;
}

function CreateRoleDialog({
  open,
  roles,
  onClose,
  onCreate,
}: CreateRoleDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [parentId, setParentId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setSlug("");
    setDescription("");
    setParentId("");
    setError(null);
    setBusy(false);
  };

  const close = () => {
    reset();
    onClose();
  };

  const save = async () => {
    if (!name.trim() || !slug.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate({
        name: name.trim(),
        slug: slug.trim(),
        description: description.trim() || undefined,
        parentId: parentId || undefined,
      });
      reset();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : close())} maxWidth="520px">
      <div className={styles.cellEditor}>
        <h2 className={styles.cellTitle}>New Role</h2>
        <AdminField label="Name">
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </AdminField>
        <AdminField label="Slug">
          <Input value={slug} onChange={(event) => setSlug(event.target.value)} />
        </AdminField>
        <AdminField label="Description">
          <Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} />
        </AdminField>
        <AdminField label="Parent">
          <Select
            value={parentId}
            options={[
              { label: "None", value: "" },
              ...roles.map((role) => ({
                label: `${role.name} (${role.slug})`,
                value: role._id,
              })),
            ]}
            onChange={setParentId}
          />
        </AdminField>
        {error ? <div className={styles.error}>{error}</div> : null}
        <DialogActions busy={busy} canSave={!!name.trim() && !!slug.trim()} onCancel={close} onSave={save} />
      </div>
    </Dialog>
  );
}

interface CreatePolicyDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate: (args: {
    name: string;
    slug: string;
    description?: string;
  }) => Promise<void>;
}

function CreatePolicyDialog({
  open,
  onClose,
  onCreate,
}: CreatePolicyDialogProps) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setName("");
    setSlug("");
    setDescription("");
    setError(null);
    setBusy(false);
  };

  const close = () => {
    reset();
    onClose();
  };

  const save = async () => {
    if (!name.trim() || !slug.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate({
        name: name.trim(),
        slug: slug.trim(),
        description: description.trim() || undefined,
      });
      reset();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : close())} maxWidth="520px">
      <div className={styles.cellEditor}>
        <h2 className={styles.cellTitle}>New Policy</h2>
        <AdminField label="Name">
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </AdminField>
        <AdminField label="Slug">
          <Input value={slug} onChange={(event) => setSlug(event.target.value)} />
        </AdminField>
        <AdminField label="Description">
          <Textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} />
        </AdminField>
        {error ? <div className={styles.error}>{error}</div> : null}
        <DialogActions busy={busy} canSave={!!name.trim() && !!slug.trim()} onCancel={close} onSave={save} />
      </div>
    </Dialog>
  );
}

function AdminField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.field}>
      <label className={styles.label}>{label}</label>
      {children}
    </div>
  );
}

function DialogActions({
  busy,
  canSave,
  onCancel,
  onSave,
}: {
  busy: boolean;
  canSave: boolean;
  onCancel: () => void;
  onSave: () => Promise<void>;
}) {
  return (
    <div className={styles.actions}>
      <Button kind="info" outlined disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button kind="primary" disabled={busy || !canSave} onClick={() => void onSave()}>
        Save
      </Button>
    </div>
  );
}
