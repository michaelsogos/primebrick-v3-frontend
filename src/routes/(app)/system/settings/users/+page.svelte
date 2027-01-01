<script lang="ts">
  import EntityTablePage from '$lib/components/entity-table-page/EntityTablePage.svelte';
  import ChangePasswordDialog from '$lib/components/entity-list-table/dialogs/ChangePasswordDialog.svelte';
  import ResetMfaDialog from '$lib/components/entity-list-table/dialogs/ResetMfaDialog.svelte';
  import type { RowCustomAction } from '@primebrick/core';

  type UserProfileListRow = {
    uuid: string;
    idp_code: string;
    display_name: string | null;
    email: string | null;
    suspended: boolean | null;
    idp_is_admin: boolean | null;
    idp_is_verified: boolean | null;
    created_at: string;
    updated_at: string;
    version: number;
    created_by?: string;
    updated_by?: string;
    deleted_at?: string;
    deleted_by?: string;
  } & Record<string, unknown>;

  let changePasswordOpen = $state(false);
  let changePasswordRow = $state<UserProfileListRow | null>(null);
  let resetMfaOpen = $state(false);
  let resetMfaRow = $state<UserProfileListRow | null>(null);
</script>

<EntityTablePage
  basePath="/api/v1/entities/user_profile"
  storageKeyPrefix="pb:users:list:"
  syncChannel="primebrick_users_sync"
  errorScopeKey="app.common.errors.scope.usersList"
  createPath="/system/settings/users/create"
  editPath="/system/settings/users/:uuid"
  customActionHandlers={{
    change_password: (row: UserProfileListRow) => {
      changePasswordRow = row;
      changePasswordOpen = true;
    },
    reset_mfa: (row: UserProfileListRow) => {
      resetMfaRow = row;
      resetMfaOpen = true;
    }
  }}
>
  {#snippet extraDialogs(uid: string, rowCustomActions: RowCustomAction[] | undefined)}
    {@const changePasswordAction = rowCustomActions?.find((a) => a.action_name === 'change_password')}
    <ChangePasswordDialog bind:open={changePasswordOpen} row={changePasswordRow} {uid} chrome={{ color: changePasswordAction?.color }} />
    {@const resetMfaAction = rowCustomActions?.find((a) => a.action_name === 'reset_mfa')}
    <ResetMfaDialog bind:open={resetMfaOpen} row={resetMfaRow} {uid} chrome={{ color: resetMfaAction?.color }} />
  {/snippet}
</EntityTablePage>
