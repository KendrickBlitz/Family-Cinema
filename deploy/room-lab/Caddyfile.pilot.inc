# Import only inside the separate HTTPS pilot virtual host.
log_skip /lab/*
handle_path /lab/* {
    header Cache-Control "no-store"
    @pilot path /api/account /api/health /api/rooms /passkey /passkey/browser /socket.io/*
    handle @pilot {
        reverse_proxy cinema-account-pilot:3407 {
            header_up X-SyncStage-Client {remote_host}
        }
    }
    respond 404
}
