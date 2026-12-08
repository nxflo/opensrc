import { describe, expect, test } from 'bun:test'
import {
  hasWorkspacePermission,
  normalizeWorkspaceRole,
  principalIsElevatedSuperuser,
  workspacePermissionsFor,
  workspacePermissionsForRole,
} from '../src/core/auth/rbac.js'

describe('workspace RBAC', () => {
  test('defaults unknown or missing roles to owner for migration safety', () => {
    expect(normalizeWorkspaceRole(undefined)).toBe('owner')
    expect(normalizeWorkspaceRole('')).toBe('owner')
    expect(normalizeWorkspaceRole('not-a-role')).toBe('owner')
  })

  test('role permission matrix keeps customer capabilities scoped', () => {
    expect(workspacePermissionsForRole('owner')).toEqual([
      'workflow_edit',
      'workflow_run',
      'integration_connect',
      'billing_access',
      'invite_issue',
      'seat_manage',
      'data_export',
      'data_write',
    ])
    expect(workspacePermissionsForRole('admin')).toEqual(workspacePermissionsForRole('owner'))
    expect(workspacePermissionsForRole('operator')).toEqual([
      'workflow_edit',
      'workflow_run',
      'integration_connect',
      'data_export',
      'data_write',
    ])
    expect(workspacePermissionsForRole('analyst')).toEqual(['data_export'])
    expect(workspacePermissionsForRole('billing-only')).toEqual(['billing_access'])
  })

  test('admin impersonation requires both superuser flag AND an elevated seat role', () => {
    // Plain owner without superuser flag never gets impersonation.
    expect(hasWorkspacePermission({ role: 'owner' }, 'admin_impersonation')).toBe(false)

    // Superuser flag elevates only owner/admin seats — analyst, operator, and
    // billing-only seats in a superuser workspace must NOT inherit admin
    // powers. This is the fix for the privilege-escalation vuln where any
    // seat in a superuser workspace could call /api/admin/impersonate.
    expect(hasWorkspacePermission({ role: 'owner', isSuperuser: true }, 'admin_impersonation')).toBe(true)
    expect(hasWorkspacePermission({ role: 'admin', isSuperuser: true }, 'admin_impersonation')).toBe(true)
    expect(hasWorkspacePermission({ role: 'operator', isSuperuser: true }, 'admin_impersonation')).toBe(false)
    expect(hasWorkspacePermission({ role: 'analyst', isSuperuser: true }, 'admin_impersonation')).toBe(false)
    expect(hasWorkspacePermission({ role: 'billing-only', isSuperuser: true }, 'admin_impersonation')).toBe(false)

    // Legacy sessions with no explicit role default to owner via
    // normalizeWorkspaceRole, so they keep their pre-seat admin powers.
    expect(hasWorkspacePermission({ isSuperuser: true }, 'admin_impersonation')).toBe(true)
    expect(hasWorkspacePermission({ role: undefined, isSuperuser: true }, 'admin_impersonation')).toBe(true)

    // workspacePermissionsFor mirrors hasWorkspacePermission.
    expect(workspacePermissionsFor({ role: 'analyst', isSuperuser: true })).not.toContain('admin_impersonation')
    expect(workspacePermissionsFor({ role: 'admin', isSuperuser: true })).toContain('admin_impersonation')
  })

  test('principalIsElevatedSuperuser gates route-level admin guards', () => {
    // Used by webServer.requireAdmin and intel.ts to keep non-owner/admin
    // seats out of /api/admin/* and /api/intel/* even when isSuperuser is set.
    expect(principalIsElevatedSuperuser({ role: 'owner', isSuperuser: true })).toBe(true)
    expect(principalIsElevatedSuperuser({ role: 'admin', isSuperuser: true })).toBe(true)
    expect(principalIsElevatedSuperuser({ role: 'operator', isSuperuser: true })).toBe(false)
    expect(principalIsElevatedSuperuser({ role: 'analyst', isSuperuser: true })).toBe(false)
    expect(principalIsElevatedSuperuser({ role: 'billing-only', isSuperuser: true })).toBe(false)
    expect(principalIsElevatedSuperuser({ role: 'owner', isSuperuser: false })).toBe(false)
    expect(principalIsElevatedSuperuser({ role: 'owner' })).toBe(false)
    // Legacy session (no role) defaults to owner via normalize, so passes.
    expect(principalIsElevatedSuperuser({ isSuperuser: true })).toBe(true)
  })
})
