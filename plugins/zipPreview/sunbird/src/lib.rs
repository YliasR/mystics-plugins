// SPDX-License-Identifier: GPL-3.0-or-later
//! ZipPreview for Sunbird (Discord Phoenix): lists the files inside `.zip` attachments by
//! fetching only the archive's Central Directory with HTTP range requests.
//!
//! Inspired by Equicord's ZipPreview plugin (Equicord contributors).
//!
//! The parser ([`zip`]), request planner ([`loader`]) and text output ([`format`]) have no
//! dependencies and build for any target, so they are tested on the host. The Sunbird glue in
//! `plugin.rs` is compiled only for `wasm32`.

pub mod format;
pub mod loader;
pub mod zip;

// The SDK's derives name the generated bindings as `crate::sunbird`, so the plugin glue has to
// live at the crate root.
#[cfg(target_arch = "wasm32")]
include!("plugin.rs");
