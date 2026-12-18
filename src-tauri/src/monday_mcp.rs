//! Cliente MCP restrito ao CP. Tokens vivem apenas durante esta execução do app.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::{rngs::OsRng, RngCore};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Manager, State};

const MCP_URL: &str = "https://mcp.monday.com/mcp";
pub const CP_BOARD_ID: &str = "18390643844";
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const REDIRECT_URI: &str = "http://localhost:17845/callback";

#[derive(Default)]
pub struct MondayMcpState {
    session: Mutex<Session>,
}

#[derive(Default)]
struct Session {
    token: Option<String>,
    expires_at: Option<Instant>,
    connecting: bool,
    generation: u64,
    reviews: HashMap<String, Review>,
}

#[derive(Clone)]
struct Review {
    draft: CreateDraft,
    created_at: Instant,
    attempted: bool,
    result: Option<Value>,
}

enum ReviewDecision {
    Send(CreateDraft),
    Completed(Value),
}

impl Review {
    fn consume(&mut self) -> Result<ReviewDecision, String> {
        if let Some(result) = &self.result {
            return Ok(ReviewDecision::Completed(result.clone()));
        }
        if self.attempted {
            return Err(
                "Envio já tentado. Consulte o CP antes de preparar outro para evitar duplicação."
                    .into(),
            );
        }
        if self.created_at.elapsed() > Duration::from_secs(600) {
            return Err("Revisão expirada. Confira os campos novamente.".into());
        }
        self.attempted = true;
        Ok(ReviewDecision::Send(self.draft.clone()))
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct CreateDraft {
    pub board_id: String,
    pub group_id: String,
    pub item_name: String,
    pub column_values: Value,
}

#[derive(Serialize)]
pub struct ConnectionStatus {
    connected: bool,
    connecting: bool,
}

#[derive(Serialize)]
pub struct PreparedReview {
    review_id: String,
    draft: CreateDraft,
}

fn random_string() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Não foi possível iniciar o cliente MCP.".into())
}

async fn bounded_json(response: reqwest::Response) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 403 => "Acesso não autorizado. Reconecte e verifique a aprovação do cliente MCP.",
            429 => "Limite da monday atingido. Aguarde antes de tentar novamente.",
            _ => "A monday não concluiu a solicitação. Nenhum reenvio automático foi feito.",
        }
        .into());
    }
    let text = bounded_text(response).await?;
    serde_json::from_str(&text).map_err(|_| "Resposta inválida da monday.".into())
}

async fn bounded_text(mut response: reqwest::Response) -> Result<String, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Falha ao ler resposta da monday.")?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err("Resposta da monday excedeu o limite de segurança.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "Resposta da monday não é UTF-8.".into())
}

fn trusted_endpoint(metadata: &Value, key: &str) -> Result<String, String> {
    let raw = metadata[key]
        .as_str()
        .ok_or("Metadados OAuth incompletos.")?;
    let url = Url::parse(raw).map_err(|_| "Endpoint OAuth inválido.")?;
    if url.scheme() != "https"
        || !matches!(url.host_str(), Some("mcp.monday.com" | "auth.monday.com"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return Err("Endpoint OAuth fora dos domínios permitidos.".into());
    }
    Ok(raw.to_owned())
}

fn open_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", url])
        .spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(url).spawn();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(url).spawn();
    result
        .map(|_| ())
        .map_err(|_| "Não foi possível abrir o navegador padrão.".into())
}

fn receive_code(listener: TcpListener, expected_state: String) -> Result<String, String> {
    listener
        .set_nonblocking(true)
        .map_err(|_| "Falha ao preparar retorno OAuth.")?;
    let deadline = Instant::now() + Duration::from_secs(180);
    while Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                let mut bytes = Vec::new();
                let mut buffer = [0u8; 1024];
                while bytes.len() < 8192 && !bytes.windows(2).any(|pair| pair == b"\r\n") {
                    match stream.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(size) => bytes.extend_from_slice(&buffer[..size]),
                    }
                }
                let request = String::from_utf8_lossy(&bytes);
                let target = request
                    .lines()
                    .next()
                    .and_then(|l| l.strip_prefix("GET "))
                    .and_then(|l| l.split(' ').next())
                    .unwrap_or("");
                let parsed = Url::parse(&format!("http://localhost{target}"));
                let mut code = None;
                let mut denied = false;
                if let Ok(url) = parsed {
                    let pairs: Vec<_> = url.query_pairs().collect();
                    let states: Vec<_> = pairs.iter().filter(|(k, _)| k == "state").collect();
                    if url.path() == "/callback"
                        && states.len() == 1
                        && states[0].1 == expected_state
                    {
                        denied = pairs.iter().any(|(k, _)| k == "error");
                        let codes: Vec<_> = pairs.iter().filter(|(k, _)| k == "code").collect();
                        if codes.len() == 1 && !codes[0].1.is_empty() {
                            code = Some(codes[0].1.to_string());
                        }
                    }
                }
                let valid = code.is_some() || denied;
                let body = if valid {
                    "Retorne ao QA Board para concluir a conexao."
                } else {
                    "Retorno OAuth invalido."
                };
                let reply = format!("HTTP/1.1 {}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", if valid { "200 OK" } else { "400 Bad Request" }, body.len(), body);
                let _ = stream.write_all(reply.as_bytes());
                if denied {
                    return Err(
                        "Autorização cancelada ou aprovação administrativa pendente.".into(),
                    );
                }
                if let Some(code) = code {
                    return Ok(code);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100))
            }
            Err(_) => return Err("Falha ao receber autorização OAuth.".into()),
        }
    }
    Err("Tempo de conexão esgotado. Tente novamente após aprovar o cliente MCP.".into())
}

async fn authorize(app: tauri::AppHandle) -> Result<(String, u64), String> {
    let http = client()?;
    let metadata = bounded_json(
        http.get("https://mcp.monday.com/.well-known/oauth-authorization-server")
            .send()
            .await
            .map_err(|_| "Falha ao descobrir autorização MCP.")?,
    )
    .await?;
    let registration = trusted_endpoint(&metadata, "registration_endpoint")?;
    let authorization = trusted_endpoint(&metadata, "authorization_endpoint")?;
    let token_endpoint = trusted_endpoint(&metadata, "token_endpoint")?;
    let listener = TcpListener::bind("127.0.0.1:17845").map_err(|_| {
        "A porta local 17845 está ocupada. Feche outra instância do QA Board e tente novamente."
    })?;
    let redirect = REDIRECT_URI.to_owned();
    // Apenas o identificador PÚBLICO do cliente é persistido, nunca tokens ou segredos.
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|_| "Falha ao obter configuração MCP local.")?;
    let registration_file = directory.join("monday-mcp-client.json");
    let cached: Option<Value> = std::fs::read_to_string(&registration_file)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok());
    let client_id = if let Some(id) = cached
        .as_ref()
        .filter(|v| v["redirect_uri"] == REDIRECT_URI)
        .and_then(|v| v["client_id"].as_str())
        .filter(|id| !id.is_empty() && id.len() < 2048)
    {
        id.to_owned()
    } else {
        let registered = bounded_json(
            http.post(registration)
                .json(&json!({
                    "client_name": "QA Board CP", "redirect_uris": [redirect],
                    "grant_types": ["authorization_code"], "response_types": ["code"],
                    "token_endpoint_auth_method": "none"
                }))
                .send()
                .await
                .map_err(|_| "Falha ao registrar o cliente MCP.")?,
        )
        .await?;
        if registered
            .get("client_secret")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
        {
            return Err("O servidor não registrou um cliente público. Não será usado segredo no executável.".into());
        }
        let id = registered["client_id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() < 2048)
            .ok_or("Registro MCP sem identificador válido.")?
            .to_owned();
        std::fs::create_dir_all(directory).map_err(|_| "Falha ao criar configuração MCP local.")?;
        std::fs::write(
            registration_file,
            json!({ "client_id": id, "redirect_uri": REDIRECT_URI }).to_string(),
        )
        .map_err(|_| "Falha ao salvar identificador público MCP.")?;
        id
    };
    let verifier = random_string();
    let state = random_string();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse(&authorization).map_err(|_| "URL OAuth inválida.")?;
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id.as_str()),
        ("redirect_uri", &redirect),
        ("response_type", "code"),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("resource", MCP_URL),
    ]);
    open_browser(url.as_str())?;
    let code = tauri::async_runtime::spawn_blocking(move || receive_code(listener, state))
        .await
        .map_err(|_| "Falha ao aguardar autorização OAuth.")??;
    let tokens = bounded_json(
        http.post(token_endpoint)
            .form(&[
                ("grant_type", "authorization_code"),
                ("client_id", client_id.as_str()),
                ("code", &code),
                ("redirect_uri", &redirect),
                ("code_verifier", &verifier),
                ("resource", MCP_URL),
            ])
            .send()
            .await
            .map_err(|_| "Falha ao concluir autorização OAuth.")?,
    )
    .await?;
    let access = tokens["access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("OAuth não retornou um token.")?;
    if !tokens["token_type"]
        .as_str()
        .is_some_and(|kind| kind.eq_ignore_ascii_case("bearer"))
    {
        return Err("OAuth retornou um tipo de token não suportado.".into());
    }
    let expires = tokens["expires_in"]
        .as_u64()
        .filter(|v| *v > 0 && *v < 31_536_000)
        .ok_or("OAuth não informou validade do token.")?;
    Ok((access.to_owned(), expires))
}

#[tauri::command]
pub fn monday_mcp_status(state: State<'_, MondayMcpState>) -> Result<ConnectionStatus, String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "Falha ao consultar sessão MCP.")?;
    Ok(ConnectionStatus {
        connected: session.token.is_some()
            && session.expires_at.is_some_and(|e| e > Instant::now()),
        connecting: session.connecting,
    })
}

#[tauri::command]
pub async fn monday_mcp_connect(
    app: tauri::AppHandle,
    state: State<'_, MondayMcpState>,
) -> Result<(), String> {
    let generation = {
        let mut session = state
            .session
            .lock()
            .map_err(|_| "Falha ao iniciar sessão MCP.")?;
        if session.connecting {
            return Err("Uma conexão já está em andamento.".into());
        }
        session.connecting = true;
        session.generation += 1;
        session.token = None;
        session.reviews.clear();
        session.generation
    };
    let result = authorize(app).await;
    let mut session = state
        .session
        .lock()
        .map_err(|_| "Falha ao guardar sessão MCP.")?;
    if session.generation != generation {
        return Err("Conexão cancelada.".into());
    }
    session.connecting = false;
    let (token, expires) = result?;
    session.token = Some(token);
    session.expires_at = Some(Instant::now() + Duration::from_secs(expires));
    Ok(())
}

#[tauri::command]
pub fn monday_mcp_disconnect(state: State<'_, MondayMcpState>) -> Result<(), String> {
    let mut session = state
        .session
        .lock()
        .map_err(|_| "Falha ao encerrar sessão MCP.")?;
    let generation = session.generation + 1;
    *session = Session {
        generation,
        ..Session::default()
    };
    Ok(())
}

fn access_token(state: &MondayMcpState) -> Result<String, String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "Falha ao consultar sessão MCP.")?;
    if !session.expires_at.is_some_and(|e| e > Instant::now()) {
        return Err("Conecte à monday novamente para continuar.".into());
    }
    session
        .token
        .clone()
        .ok_or("Conecte à monday para continuar.".into())
}

struct McpClient {
    http: Client,
    token: String,
    session_id: Option<String>,
    protocol: String,
}

async fn read_rpc(mut response: reqwest::Response, id: u64) -> Result<Value, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Falha ao ler resposta MCP.")?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err("Resposta MCP excedeu o limite de segurança.".into());
        }
        bytes.extend_from_slice(&chunk);
        if let Ok(text) = std::str::from_utf8(&bytes) {
            match parse_rpc(text, id) {
                Ok(result) => return Ok(result),
                Err(error) if error == "A ferramenta MCP recusou a operação." => {
                    return Err(error)
                }
                _ => {}
            }
        }
    }
    parse_rpc(
        std::str::from_utf8(&bytes).map_err(|_| "Resposta MCP não é UTF-8.")?,
        id,
    )
}

fn parse_rpc(text: &str, id: u64) -> Result<Value, String> {
    let values: Vec<Value> = if let Ok(value) = serde_json::from_str(text) {
        vec![value]
    } else {
        text.replace("\r\n", "\n")
            .split("\n\n")
            .filter_map(|event| {
                let data = event
                    .lines()
                    .filter_map(|l| l.strip_prefix("data:").map(str::trim_start))
                    .collect::<Vec<_>>()
                    .join("\n");
                serde_json::from_str(&data).ok()
            })
            .collect()
    };
    let value = values
        .into_iter()
        .find(|v| v["id"].as_u64() == Some(id))
        .ok_or("Resposta MCP sem correlação válida.")?;
    if value.get("error").is_some() {
        return Err("A ferramenta MCP recusou a operação.".into());
    }
    value
        .get("result")
        .cloned()
        .ok_or("Resposta MCP sem resultado.".into())
}

impl McpClient {
    async fn rpc(&mut self, id: Option<u64>, method: &str, params: Value) -> Result<Value, String> {
        let mut body = json!({ "jsonrpc": "2.0", "method": method, "params": params });
        if let Some(id) = id {
            body["id"] = json!(id);
        }
        let mut request = self
            .http
            .post(MCP_URL)
            .bearer_auth(&self.token)
            .header("Accept", "application/json, text/event-stream")
            .json(&body);
        if let Some(session_id) = &self.session_id {
            request = request.header("Mcp-Session-Id", session_id);
        }
        if method != "initialize" {
            request = request.header("MCP-Protocol-Version", &self.protocol);
        }
        let response = request.send().await.map_err(|_| {
            "Falha de rede MCP. Operações de criação não são reenviadas automaticamente."
        })?;
        if !response.status().is_success() {
            return bounded_json(response).await;
        }
        if let Some(header) = response.headers().get("Mcp-Session-Id") {
            self.session_id = Some(
                header
                    .to_str()
                    .map_err(|_| "Sessão MCP inválida.")?
                    .to_owned(),
            );
        }
        if let Some(id) = id {
            read_rpc(response, id).await
        } else {
            Ok(Value::Null)
        }
    }

    async fn new(token: String) -> Result<Self, String> {
        let mut mcp = Self {
            http: client()?,
            token,
            session_id: None,
            protocol: "2025-03-26".into(),
        };
        let init = mcp
            .rpc(
                Some(1),
                "initialize",
                json!({
                    "protocolVersion": mcp.protocol, "capabilities": {},
                    "clientInfo": { "name": "qa-board-cp", "version": "0.1.0" }
                }),
            )
            .await?;
        let version = init["protocolVersion"]
            .as_str()
            .ok_or("MCP não informou versão do protocolo.")?;
        if !matches!(version, "2025-03-26" | "2025-06-18" | "2025-11-25") {
            return Err("Versão MCP não suportada.".into());
        }
        mcp.protocol = version.into();
        mcp.rpc(None, "notifications/initialized", json!({}))
            .await?;
        let tools = mcp.rpc(Some(2), "tools/list", json!({})).await?;
        let api = tools["tools"]
            .as_array()
            .and_then(|items| items.iter().find(|t| t["name"] == "all_monday_api"))
            .ok_or("MCP não disponibilizou a ferramenta de API necessária.")?;
        if api["inputSchema"]["properties"]["query"]["type"] != "string"
            || api["inputSchema"]["properties"]["variables"]["type"] != "string"
        {
            return Err(
                "Schema da ferramenta MCP mudou. Atualize o QA Board antes de enviar.".into(),
            );
        }
        Ok(mcp)
    }

    async fn graphql(&mut self, query: &str, variables: Value) -> Result<Value, String> {
        let result = self.rpc(Some(3), "tools/call", json!({ "name": "all_monday_api", "arguments": { "query": query, "variables": variables.to_string() } })).await?;
        if result["isError"] == true {
            return Err("A monday recusou a operação. Revise permissões e campos do CP.".into());
        }
        let payload = if let Some(structured) = result.get("structuredContent") {
            structured.clone()
        } else {
            let text = result["content"]
                .as_array()
                .and_then(|blocks| blocks.iter().find(|b| b["type"] == "text"))
                .and_then(|b| b["text"].as_str())
                .ok_or("Ferramenta MCP sem dados JSON.")?;
            serde_json::from_str(text)
                .map_err(|_| "Ferramenta MCP retornou formato não suportado.")?
        };
        if payload["errors"].as_array().is_some_and(|e| !e.is_empty()) {
            return Err(
                "A monday rejeitou os campos solicitados. Nenhum reenvio automático foi feito."
                    .into(),
            );
        }
        Ok(payload.get("data").cloned().unwrap_or(payload))
    }
}

const BOARD_QUERY: &str = "query ($board: [ID!]!) { boards(ids: $board) { id name groups { id title } columns { id title type settings_str } } }";
const ITEMS_QUERY: &str = "query ($board: [ID!]!, $cursor: String) { boards(ids: $board) { items_page(limit: 100, cursor: $cursor) { cursor items { id name url group { id title } column_values { id text type ... on BoardRelationValue { linked_items { id name } } } } } } }";
const CREATE_QUERY: &str = "mutation ($board: ID!, $group: String!, $name: String!, $values: JSON!) { create_item(board_id: $board, group_id: $group, item_name: $name, column_values: $values, create_labels_if_missing: false) { id name url } }";

#[tauri::command]
pub async fn monday_mcp_board(state: State<'_, MondayMcpState>) -> Result<Value, String> {
    let mut mcp = McpClient::new(access_token(&state)?).await?;
    let data = mcp
        .graphql(BOARD_QUERY, json!({ "board": [CP_BOARD_ID] }))
        .await?;
    let board = data["boards"]
        .as_array()
        .and_then(|b| b.first())
        .ok_or("O board CP não está acessível.")?;
    if board["id"] != CP_BOARD_ID {
        return Err("Resposta fora do board CP.".into());
    }
    Ok(board.clone())
}

#[tauri::command]
pub async fn monday_mcp_items(
    state: State<'_, MondayMcpState>,
    cursor: Option<String>,
) -> Result<Value, String> {
    if cursor.as_ref().is_some_and(|c| c.len() > 4096) {
        return Err("Cursor inválido.".into());
    }
    let mut mcp = McpClient::new(access_token(&state)?).await?;
    let data = mcp
        .graphql(
            ITEMS_QUERY,
            json!({ "board": [CP_BOARD_ID], "cursor": cursor }),
        )
        .await?;
    data["boards"][0]
        .get("items_page")
        .cloned()
        .ok_or("Não foi possível consultar cards do CP.".into())
}

fn validate_draft(draft: &CreateDraft) -> Result<(), String> {
    if draft.board_id != CP_BOARD_ID {
        return Err("Criação permitida somente no board CP.".into());
    }
    if draft.item_name.trim().is_empty()
        || draft.item_name.len() > 1024
        || draft.group_id.is_empty()
    {
        return Err("Informe título e grupo válidos.".into());
    }
    let columns = draft
        .column_values
        .as_object()
        .ok_or("Campos do card devem ser um objeto JSON.")?;
    if columns.len() > 30 || draft.column_values.to_string().len() > 64 * 1024 {
        return Err("Card excede o limite de segurança.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn monday_mcp_prepare(
    state: State<'_, MondayMcpState>,
    mut draft: CreateDraft,
) -> Result<PreparedReview, String> {
    access_token(&state)?;
    draft.item_name = draft.item_name.trim().to_owned();
    validate_draft(&draft)?;
    let review_id = random_string();
    let mut session = state
        .session
        .lock()
        .map_err(|_| "Falha ao preparar revisão.")?;
    session
        .reviews
        .retain(|_, r| r.created_at.elapsed() < Duration::from_secs(600));
    if session.reviews.len() >= 20 {
        return Err("Há muitas revisões abertas. Reconecte para limpar a sessão.".into());
    }
    session.reviews.insert(
        review_id.clone(),
        Review {
            draft: draft.clone(),
            created_at: Instant::now(),
            attempted: false,
            result: None,
        },
    );
    Ok(PreparedReview { review_id, draft })
}

#[tauri::command]
pub async fn monday_mcp_confirm(
    state: State<'_, MondayMcpState>,
    review_id: String,
) -> Result<Value, String> {
    let token = access_token(&state)?;
    // Inicialização e descoberta são leituras. Nenhuma criação ocorre antes de consumir a revisão.
    let mut mcp = McpClient::new(token).await?;
    let draft = {
        let mut session = state
            .session
            .lock()
            .map_err(|_| "Falha ao confirmar revisão.")?;
        let review = session
            .reviews
            .get_mut(&review_id)
            .ok_or("Revisão não encontrada. Prepare novamente.")?;
        match review.consume()? {
            ReviewDecision::Completed(result) => return Ok(result),
            ReviewDecision::Send(draft) => draft,
        }
    };
    let result = mcp.graphql(CREATE_QUERY, json!({ "board": CP_BOARD_ID, "group": draft.group_id, "name": draft.item_name, "values": draft.column_values.to_string() })).await?;
    let item = result
        .get("create_item")
        .filter(|i| i["id"].as_str().is_some())
        .cloned()
        .ok_or("Resultado de criação inconclusivo. Consulte o CP antes de tentar novamente.")?;
    if let Ok(mut session) = state.session.lock() {
        if let Some(review) = session.reviews.get_mut(&review_id) {
            review.result = Some(item.clone());
        }
    }
    Ok(item)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reviews_expire_and_cannot_be_sent_twice() {
        let draft = CreateDraft {
            board_id: CP_BOARD_ID.into(),
            group_id: "topics".into(),
            item_name: "Snapshot".into(),
            column_values: json!({"status": {"label": "Bug"}}),
        };
        let mut review = Review {
            draft,
            created_at: Instant::now(),
            attempted: false,
            result: None,
        };
        match review.consume().unwrap() {
            ReviewDecision::Send(snapshot) => assert_eq!(snapshot.item_name, "Snapshot"),
            _ => panic!("A revisão deveria permitir somente o primeiro envio."),
        }
        assert!(review.consume().is_err());
        review.result = Some(json!({"id":"123"}));
        assert!(matches!(
            review.consume().unwrap(),
            ReviewDecision::Completed(_)
        ));
        review.result = None;
        review.attempted = false;
        review.created_at = Instant::now() - Duration::from_secs(601);
        assert!(review.consume().is_err());
        assert!(!review.attempted);
    }

    #[test]
    fn rpc_json_and_stream_require_matching_id() {
        assert_eq!(
            parse_rpc(r#"{"jsonrpc":"2.0","id":3,"result":{"ok":true}}"#, 3).unwrap()["ok"],
            true
        );
        assert_eq!(
            parse_rpc(
                "event: message\ndata: {\"id\":3,\"result\":{\"ok\":true}}\n\n",
                3
            )
            .unwrap()["ok"],
            true
        );
        assert!(parse_rpc(r#"{"id":4,"result":{}}"#, 3).is_err());
        assert!(parse_rpc(r#"{"id":3,"error":{"message":"secret"}}"#, 3)
            .unwrap_err()
            .find("secret")
            .is_none());
    }

    #[test]
    fn creation_is_cp_only_and_oauth_hosts_are_restricted() {
        let mut draft = CreateDraft {
            board_id: CP_BOARD_ID.into(),
            group_id: "topics".into(),
            item_name: "Teste".into(),
            column_values: json!({}),
        };
        assert!(validate_draft(&draft).is_ok());
        draft.board_id = "other".into();
        assert!(validate_draft(&draft).is_err());
        assert!(trusted_endpoint(
            &json!({"token_endpoint":"http://mcp.monday.com/token"}),
            "token_endpoint"
        )
        .is_err());
        assert!(trusted_endpoint(
            &json!({"token_endpoint":"https://evil.example/token"}),
            "token_endpoint"
        )
        .is_err());
        assert!(trusted_endpoint(
            &json!({"token_endpoint":"https://mcp.monday.com/token"}),
            "token_endpoint"
        )
        .is_ok());
    }
}
