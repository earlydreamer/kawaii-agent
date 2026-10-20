Pod::Spec.new do |s|
  s.name = 'HermesLoopback'
  s.version = '0.0.1'
  s.summary = 'Ephemeral loopback callback for the Hermes native PKCE probe'
  s.description = s.summary
  s.license = { :type => 'MIT' }
  s.author = 'Kawaii Hermes contributors'
  s.homepage = 'https://github.com/earlydreamer/kawaii-agent-desktop'
  s.source = { :git => 'https://github.com/earlydreamer/kawaii-agent-desktop.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Network', 'SafariServices'
  s.source_files = '**/*.swift'
end
