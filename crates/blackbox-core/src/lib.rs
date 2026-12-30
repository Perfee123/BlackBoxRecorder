//! Local development session recording.
pub mod backend;
pub mod capsule;
pub mod checkpoint;
pub mod client;
pub mod codex;
pub mod contract;
pub mod desktop;
pub mod files;
pub mod gateway;
pub mod git;
pub mod guardian;
pub mod memory;
pub mod mock;
pub mod present;
pub mod recovery;
pub mod registry;
pub mod session;
pub mod storage;
pub mod store;
pub mod verify;
#[cfg(windows)]
mod windows;
