require 'xcodeproj'

# Only modifies the ignored Expo-generated project in the current build copy.
path = Dir['ios/*.xcodeproj'].fetch(0)
project = Xcodeproj::Project.open(path)
app = project.targets.find { |target| target.product_type == 'com.apple.product-type.application' }
abort 'Expected one generated app target' unless app
target = project.targets.find { |candidate| candidate.name == 'ProbeUITests' }
unless target
  target = project.new_target(:ui_test_bundle, 'ProbeUITests', :ios, '16.4')
  file = project.main_group.new_file('../scripts/ios/ProbeUITests.swift')
  target.source_build_phase.add_file_reference(file)
  target.add_dependency(app)
end
target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => 'dev.earlydreamer.kawaiihermesprobe.uitests',
    'PRODUCT_NAME' => 'ProbeUITests',
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'CODE_SIGN_STYLE' => 'Automatic',
    'DEVELOPMENT_TEAM' => ARGV.fetch(0),
    'TEST_TARGET_NAME' => app.name,
    'SWIFT_VERSION' => '5.0',
    'TARGETED_DEVICE_FAMILY' => '1',
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_build_target(target, false)
scheme.add_test_target(target)
scheme.set_launch_target(app)
scheme.save_as(project.path, 'HermesProbeDevice', true)
puts 'Prepared isolated device UI test target'
