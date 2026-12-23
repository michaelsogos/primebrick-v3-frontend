/**
 * RFC7807 Error Mapper
 * Maps backend RFC7807 errors (status + internal_code) to frontend i18n message keys.
 * This allows the frontend to show translated, user-friendly error messages.
 */

export function mapRFC7807ToMessageKey(
	error: { status: number; internal_code?: string; detail?: string }
): { key: string; minutes?: number } | undefined {
	if (error.status === 401) {
		// Whitelist: these internal_code are camouflaged with the same generic message for security.
		// AUTH_FAILED is the R18 uniform anti-enumeration code — the BE never distinguishes
		// user-not-exists / wrong-password / account-locked on the wire anymore, so the
		// account_locked branch is gone: every credential failure lands on invalid_credentials.
		const genericAuthCodes = ['invalid_grant', 'user_not_found', 'account_disabled', 'AUTH_FAILED'];

		if (!error.internal_code || genericAuthCodes.includes(error.internal_code)) {
			return { key: 'app.auth.login.invalid_credentials' };
		}

		if (
			error.internal_code === 'MFA_CHALLENGE_EXPIRED' ||
			error.internal_code === 'MFA_CHALLENGE_TOKEN_INVALID' ||
			error.internal_code === 'MFA_CHALLENGE_TOKEN_MALFORMED'
		) {
			return { key: 'app.auth.login.mfa.challenge_expired' };
		}

		if (error.internal_code === 'MFA_INVALID_CODE') {
			return { key: 'app.auth.login.mfa.invalid_code' };
		}
	}

	if (error.status === 403) {
		if (error.internal_code === 'user_no_permission') {
			return { key: 'app.auth.login.user_no_permission' };
		}
	}

	// For other status codes (400, 500, etc.), return undefined to use the raw detail message
	// The error card in the ErrorsPanel will show the exact backend message
	return undefined;
}
