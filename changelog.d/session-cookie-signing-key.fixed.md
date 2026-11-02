A session cookie renewed during a key rotation is now signed with the new
key, so it stays valid after `WAGGLE_SECRET_KEY_LEGACY` is removed.
