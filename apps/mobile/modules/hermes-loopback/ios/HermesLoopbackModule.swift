import ExpoModulesCore
import Network
import SafariServices

// All state is confined to the main queue. The Safari sheet keeps this small
// loopback flow foregrounded; no background entitlement or embedded web view.
private final class LoginBrowserDelegate: NSObject, SFSafariViewControllerDelegate {
  var cancelled: (() -> Void)?
  func safariViewControllerDidFinish(_ controller: SFSafariViewController) { cancelled?() }
}

public final class HermesLoopbackModule: Module {
  private var listener: NWListener?
  private var starting: Promise?
  private var waiter: Promise?
  private var result: [String: String]?
  private var failure: String?
  private var expectedState = ""
  private var deadline: DispatchWorkItem?
  private var browser: SFSafariViewController?
  private let browserDelegate = LoginBrowserDelegate()
  private var connections: [NWConnection] = []

  public func definition() -> ModuleDefinition {
    Name("HermesLoopback")
    AsyncFunction("start") { (state: String, promise: Promise) in
      self.start(state, promise)
    }.runOnQueue(.main)
    AsyncFunction("waitForCallback") { (promise: Promise) in
      if let result = self.result { promise.resolve(result) }
      else if let failure = self.failure { promise.reject("LOGIN_CALLBACK", failure) }
      else if self.listener == nil { promise.reject("LOGIN_NOT_STARTED", "Start login first") }
      else if self.waiter != nil { promise.reject("LOGIN_BUSY", "Already awaiting callback") }
      else { self.waiter = promise }
    }.runOnQueue(.main)
    AsyncFunction("openBrowser") { (raw: String, promise: Promise) in
      guard self.listener != nil, self.browser == nil,
        let url = URL(string: raw), url.scheme == "https", url.host != nil,
        url.path.hasSuffix("/auth/native/authorize"),
        let presenter = self.appContext?.utilities?.currentViewController()
      else { promise.reject("LOGIN_BROWSER", "Cannot open official login"); return }
      let browser = SFSafariViewController(url: url)
      self.browserDelegate.cancelled = { [weak self] in self?.stop("Login cancelled in browser") }
      browser.delegate = self.browserDelegate
      self.browser = browser
      presenter.present(browser, animated: true) { promise.resolve() }
    }.runOnQueue(.main)
    AsyncFunction("cancel") { self.stop("Login cancelled") }.runOnQueue(.main)
    OnDestroy { DispatchQueue.main.async { self.stop("Module closed") } }
  }

  private func start(_ state: String, _ promise: Promise) {
    guard state.count >= 32 else { promise.reject("LOGIN_STATE", "Invalid login state"); return }
    guard listener == nil else { promise.reject("LOGIN_BUSY", "Login already in progress"); return }
    result = nil
    failure = nil
    expectedState = state
    do {
      let parameters = NWParameters.tcp
      parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
      let listener = try NWListener(using: parameters)
      self.listener = listener
      starting = promise
      listener.stateUpdateHandler = { [weak self, weak listener] status in
        guard let self, let listener, self.listener === listener else { return }
        switch status {
        case .ready:
          guard let port = listener.port else { self.stop("Listener has no port"); return }
          self.starting?.resolve("http://127.0.0.1:\(port.rawValue)/callback")
          self.starting = nil
        case .failed: self.stop("Login listener failed")
        // stop() clears self.listener before cancelling, so a cancel that still finds this
        // listener current came from the system (e.g. reclaimed while the app was suspended).
        case .cancelled: self.stop("Login listener was closed by the system")
        default: break
        }
      }
      listener.newConnectionHandler = { [weak self] connection in
        guard let self, self.connections.count < 4 else { connection.cancel(); return }
        self.connections.append(connection)
        connection.stateUpdateHandler = { [weak self, weak connection] state in
          if case .cancelled = state, let connection {
            self?.connections.removeAll { $0 === connection }
          }
        }
        connection.start(queue: .main)
        let timeout = DispatchWorkItem { connection.cancel() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: timeout)
        self.receive(connection, buffer: Data(), timeout: timeout)
      }
      let deadline = DispatchWorkItem { [weak self] in self?.stop("Login callback timed out") }
      self.deadline = deadline
      DispatchQueue.main.asyncAfter(deadline: .now() + 300, execute: deadline)
      listener.start(queue: .main)
    } catch { stop("Cannot bind login listener") }
  }

  private func receive(_ connection: NWConnection, buffer: Data, timeout: DispatchWorkItem) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] data, _, done, error in
      guard let self else { connection.cancel(); return }
      let owner = self.listener
      var buffer = buffer
      if let data { buffer.append(data) }
      if buffer.count > 8192 { self.close(connection, timeout); return }
      if let end = buffer.firstIndex(of: 10) {
        let line = String(decoding: buffer[..<end], as: UTF8.self)
        let parts = line.split(whereSeparator: { $0 == " " || $0 == "\r" })
        let components = parts.count == 3 && parts[0] == "GET"
          ? URLComponents(string: "http://127.0.0.1" + String(parts[1])) : nil
        let values = components?.queryItems ?? []
        let states = values.filter { $0.name == "state" }
        let codes = values.filter { $0.name == "code" }
        let errors = values.filter { $0.name == "error" }
        let valid = self.listener != nil && components?.path == "/callback" && states.count == 1
          && states[0].value == self.expectedState
        let code = codes.count == 1 ? codes[0].value : nil
        let rejected = errors.count == 1 && !(errors[0].value ?? "").isEmpty
        let accepted = valid && (!(code ?? "").isEmpty || rejected)
        let body = Data((accepted ? "<!doctype html><title>Hermes</title><p>Login complete. Return to the app.</p>"
          : "<!doctype html><title>Hermes</title><p>Waiting for login.</p>").utf8)
        let header = "HTTP/1.1 \(accepted ? "200 OK" : "400 Bad Request")\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        connection.send(content: Data(header.utf8) + body, completion: .contentProcessed { _ in
          self.close(connection, timeout)
          guard accepted, let owner, self.listener === owner else { return }
          self.listener?.cancel()
          self.listener = nil
          self.deadline?.cancel()
          self.deadline = nil
          if rejected {
            self.failure = "Gateway rejected login"
            self.waiter?.reject("LOGIN_REJECTED", self.failure!)
          } else {
            self.result = ["code": code!, "state": self.expectedState]
            self.waiter?.resolve(self.result!)
          }
          self.waiter = nil
          self.browser?.dismiss(animated: true)
          self.browser = nil
        })
      } else if done || error != nil { self.close(connection, timeout) }
      else { self.receive(connection, buffer: buffer, timeout: timeout) }
    }
  }

  private func close(_ connection: NWConnection, _ timeout: DispatchWorkItem) {
    timeout.cancel()
    connection.cancel()
    connections.removeAll { $0 === connection }
  }

  private func stop(_ reason: String) {
    listener?.cancel()
    listener = nil
    deadline?.cancel()
    deadline = nil
    connections.forEach { $0.cancel() }
    connections.removeAll()
    starting?.reject("LOGIN_CANCELLED", reason)
    starting = nil
    waiter?.reject("LOGIN_CANCELLED", reason)
    waiter = nil
    result = nil
    failure = reason
    expectedState = ""
    browser?.dismiss(animated: true)
    browser = nil
  }
}
