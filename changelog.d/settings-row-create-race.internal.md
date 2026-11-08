Two syncs creating one user's settings row at once no longer collide on
`settings_pkey`, which left one account re-syncing 30 s later instead of
after its interval.
