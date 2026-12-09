// SPDX-License-Identifier: GPL-3.0-or-later
// Sunbird glue: the "Preview ZIP contents" message action, the viewer page with its copy button,
// and the optional summary line under messages whose archive was previewed.
//
// Included at the crate root on wasm32, because the SDK's derives refer to the generated
// bindings through `crate::sunbird`.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;

use exports::sunbird::plugin::ui_handler::Event;
use sunbird::plugin::{
    entities::{Attachment, Message},
    http::{self, FetchError, Method, Request as HttpRequest},
    log::{Level, write},
    types::Place,
    ui::{
        Action, Align, Button, ButtonStyle, Choice, Component, Decorator, MessageAction, Mounted, Node, Piece,
        Rendered, Space, Stack, Text, TextStyle, add_message_action, choose, copy, decorate, open_page, toast,
    },
};
use sunbird_sdk::Decoration;

use crate::loader::{Limits, Listing, Loader, Reply, Step};

/// Summaries remembered for the line under messages.
const MAX_SUMMARIES: usize = 200;
/// Characters of an archive name kept in titles and menus.
const MAX_TITLE: usize = 80;
/// Tag for nodes that never send events.
const STATIC: u32 = 1000;

#[derive(sunbird_sdk::Settings)]
struct Options {
    #[setting(
        key = "summary",
        title = "Summary under messages",
        description = "After previewing, show the file count and size under the message",
        default = true
    )]
    summary: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, sunbird_sdk::Tag)]
enum Hook {
    Preview,
    Summary,
    Page,
    Copy,
}

struct Held {
    _action: Action,
    summary: Option<Decorator>,
}

/// The open viewer page. `id` tells a finished load whether its page is still the one on screen.
struct Page {
    id: u32,
    _mounted: Mounted,
    root: Node,
    status: Node,
    list: Option<String>,
}

thread_local! {
    static HELD: RefCell<Option<Held>> = const { RefCell::new(None) };
    static PAGE: RefCell<Option<Page>> = const { RefCell::new(None) };
    static NEXT_PAGE: Cell<u32> = const { Cell::new(0) };
    static SUMMARIES: RefCell<VecDeque<(u64, String)>> = const { RefCell::new(VecDeque::new()) };
}

fn ui_err(err: sunbird::plugin::ui::UiError) -> String {
    err.name().to_owned()
}

fn stack(gap: Space, align: Align) -> Stack {
    Stack { gap, align, wrap: false }
}

fn text(value: String, style: TextStyle) -> Component {
    Component::Text(Text { value, style, color: None })
}

fn node(tag: u32, component: &Component) -> Result<Node, String> {
    Node::create(tag, component).map_err(ui_err)
}

/// A `.zip` attachment's display name and download URL.
fn zip_attachment(attachment: &Attachment) -> Option<(String, String)> {
    let name = attachment.filename().unwrap_or_default();
    let content_type = attachment.content_type().unwrap_or_default().to_ascii_lowercase();
    let is_zip = name.to_ascii_lowercase().ends_with(".zip")
        || matches!(content_type.as_str(), "application/zip" | "application/x-zip-compressed");
    if !is_zip {
        return None;
    }
    let url = attachment.url().or_else(|| attachment.proxy_url())?;
    let name = if name.is_empty() { "archive.zip".to_owned() } else { name };
    Some((format::clean(&name, MAX_TITLE), url))
}

fn zips(message: &Message) -> Vec<(String, String)> {
    message.attachments().iter().filter_map(zip_attachment).collect()
}

fn fetch_error(err: FetchError) -> String {
    match err {
        FetchError::BadUrl => "The attachment URL is invalid".to_owned(),
        FetchError::Timeout => "The download timed out".to_owned(),
        FetchError::TooLarge => "The server sent more data than Sunbird allows".to_owned(),
        FetchError::Network(reason) => format!("Network error: {reason}"),
    }
}

async fn load(url: &str) -> Result<Listing, String> {
    let (mut loader, mut request) = Loader::new(Limits::default());
    loop {
        let headers = request
            .range_header()
            .map(|range| vec![("Range".to_owned(), range)])
            .unwrap_or_default();
        let response = http::fetch(HttpRequest { method: Method::Get, url: url.to_owned(), headers, body: None })
            .await
            .map_err(fetch_error)?;
        let reply = Reply::from_parts(response.status, &response.headers, response.body);
        match loader.feed(reply).map_err(|err| err.to_string())? {
            Step::Fetch(next) => request = next,
            Step::Done(listing) => return Ok(listing),
        }
    }
}

fn open(name: &str) -> Result<u32, String> {
    let root = node(Hook::Page.into(), &Component::Column(stack(Space::Md, Align::Stretch)))?;
    let status = node(STATIC, &text("Reading the archive's file list…".to_owned(), TextStyle::Muted))?;
    root.insert(&status, None);
    let mounted = open_page(name, &root).map_err(ui_err)?;
    let id = NEXT_PAGE.get().wrapping_add(1);
    NEXT_PAGE.set(id);
    PAGE.set(Some(Page { id, _mounted: mounted, root, status, list: None }));
    Ok(id)
}

/// Fills page `id` with the listing, unless the user has closed it or opened another meanwhile.
fn fill(id: u32, result: &Result<Listing, String>) -> Result<(), String> {
    PAGE.with_borrow_mut(|page| {
        let Some(page) = page.as_mut().filter(|page| page.id == id) else {
            return Ok(());
        };
        let listing = match result {
            Ok(listing) => listing,
            Err(err) => return page.status.update(&text(err.clone(), TextStyle::Body)).map_err(ui_err),
        };
        let totals = format::totals(&listing.entries);
        page.status.update(&text(format::describe(&totals), TextStyle::Heading)).map_err(ui_err)?;

        let mut notes = vec![format!("{} compressed", format::size(totals.compressed))];
        if let Some(size) = listing.archive_size {
            notes.push(format!("{} archive", format::size(size)));
        }
        if totals.encrypted > 0 {
            notes.push(format!("{} encrypted", totals.encrypted));
        }
        if listing.zip64 {
            notes.push("ZIP64".to_owned());
        }
        page.root.insert(&node(STATIC, &text(notes.join(" · "), TextStyle::Muted))?, None);

        if totals.files > 0 {
            let actions = node(STATIC, &Component::Row(stack(Space::Sm, Align::Center)))?;
            let copy_button = node(
                Hook::Copy.into(),
                &Component::Button(Button {
                    label: "Copy file list".to_owned(),
                    icon: None,
                    style: ButtonStyle::Secondary,
                    active: false,
                    disabled: false,
                }),
            )?;
            actions.insert(&copy_button, None);
            page.root.insert(&actions, None);
            page.list = Some(format::file_list(&listing.entries));
        }
        if !listing.entries.is_empty() {
            let tree = node(STATIC, &text(format::tree(&listing.entries, format::MAX_TREE_LINES), TextStyle::Code))?;
            let _ = tree.set_code_highlight(false);
            page.root.insert(&tree, None);
        }
        Ok(())
    })
}

fn remember(message: u64, line: String) {
    SUMMARIES.with_borrow_mut(|summaries| {
        summaries.retain(|(id, _)| *id != message);
        if summaries.len() >= MAX_SUMMARIES {
            summaries.pop_front();
        }
        summaries.push_back((message, line));
    });
    HELD.with_borrow(|held| {
        if let Some(summary) = held.as_ref().and_then(|held| held.summary.as_ref()) {
            summary.invalidate(Some(message));
        }
    });
}

async fn preview(message: Option<u64>, name: String, url: String) {
    let id = match open(&name) {
        Ok(id) => id,
        Err(err) => {
            write(Level::Warn, &format!("zip-preview: cannot open page: {err}"));
            toast("Could not open the ZIP preview");
            return;
        }
    };
    let result = load(&url).await;
    if let Err(err) = &result {
        write(Level::Info, &format!("zip-preview: {name}: {err}"));
    }
    if let (Ok(listing), Some(message)) = (&result, message) {
        remember(message, format::summary_line(&name, &format::totals(&listing.entries)));
    }
    if let Err(err) = fill(id, &result) {
        write(Level::Warn, &format!("zip-preview: cannot show listing: {err}"));
    }
}

struct ZipPreview;

#[sunbird_sdk::plugin(
    tags: Hook,
    settings: Options,
    grants: [http],
    description: "Lists the files inside ZIP attachments without downloading them",
    version: "1.0.0",
    author: "mystic",
)]
impl Plugin for ZipPreview {
    async fn init() -> Result<(), String> {
        let action = add_message_action(
            Hook::Preview.into(),
            &MessageAction {
                row: Choice { label: "Preview ZIP contents".to_owned(), icon: None, danger: false },
                priority: 0,
                conditional: true,
                children: Vec::new(),
            },
        )
        .map_err(ui_err)?;
        let summary = decorate(Hook::Summary.into(), Decoration::MessageContent.name(), 0).ok();
        HELD.set(Some(Held { _action: action, summary }));
        Ok(())
    }

    async fn setting_changed(_key: OptionsKey, _settings: Options) {
        HELD.with_borrow(|held| {
            if let Some(summary) = held.as_ref().and_then(|held| held.summary.as_ref()) {
                summary.invalidate(None);
            }
        });
    }

    fn action_visible(_tag: Hook, message: &Message) -> bool {
        message.attachments().iter().any(|attachment| zip_attachment(attachment).is_some())
    }

    async fn message_action(_tag: Hook, _child: Option<u32>, message: &Message) {
        let mut found = zips(message);
        let message_id = message.id();
        let index = match found.len() {
            0 => {
                toast("This message has no ZIP attachments");
                return;
            }
            1 => 0,
            _ => {
                let options: Vec<Choice> = found
                    .iter()
                    .map(|(name, _)| Choice { label: name.clone(), icon: None, danger: false })
                    .collect();
                match choose(Some("Preview which archive?".to_owned()), None, options).await {
                    Some(index) => index as usize,
                    None => return,
                }
            }
        };
        if index >= found.len() {
            return;
        }
        let (name, url) = found.swap_remove(index);
        preview(message_id, name, url).await;
    }

    async fn ui_event(tag: Hook, event: Event, _place: Place) {
        match (tag, event) {
            (Hook::Page, Event::Dismissed) => {
                PAGE.set(None);
            }
            (Hook::Copy, Event::Press) => {
                PAGE.with_borrow(|page| {
                    if let Some(list) = page.as_ref().and_then(|page| page.list.as_deref()) {
                        copy(list);
                        toast("Copied file list");
                    }
                });
            }
            _ => {}
        }
    }

    fn render(tag: Hook, id: u64) -> Option<Rendered> {
        if tag != Hook::Summary || !Options::load().summary {
            return None;
        }
        let line = SUMMARIES.with_borrow(|summaries| {
            summaries.iter().find(|(message, _)| *message == id).map(|(_, line)| line.clone())
        })?;
        Some(Rendered {
            pieces: vec![Piece { text: format!("📦 {line}"), color: None, icons: Vec::new() }],
            tint: None,
        })
    }
}
