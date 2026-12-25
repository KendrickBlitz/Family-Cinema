# Import in the GLOBAL options block of a dedicated Caddy instance.
# Route-level log_skip only applies to access logs. Errors can include request
# objects, proxy headers, and upstream messages containing URLs.
log default {
	format filter {
		wrap json
		fields {
			request delete
			headers delete
			resp_headers delete
			uri delete
			url delete
			msg delete
			error delete
		}
	}
}
