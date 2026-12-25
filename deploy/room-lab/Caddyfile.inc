log_skip /lab/*
handle_path /lab/* {
	header Cache-Control "no-store"
	@signal path /livekit/rtc /livekit/rtc/*
	handle @signal {
		route {
			forward_auth cinema-lab:3407 {
				uri /internal/check
				header_up -Upgrade
				header_up -Connection
				header_up -Sec-WebSocket-*
				header_up X-Lab-Token {query.access_token}
			}
			uri strip_prefix /livekit
			reverse_proxy cinema-lab-livekit:7880
		}
	}
	@account path /api/account /api/chat /passkey /passkey/browser
	handle @account {
		reverse_proxy cinema-lab:3407 {
			header_up X-SyncStage-Client {remote_host}
		}
	}
	@lab path /api/updates/* /api/update-result /api/health /api/rooms /api/sounds /socket.io/* /uploads/sounds/*
	handle @lab {
		reverse_proxy cinema-lab:3407 {
			header_up X-SyncStage-Client {remote_host}
		}
	}
	respond / "SyncStage Lab - Paste this complete invitation link into the Windows lab client." 200
	respond 404
}
