# Generate a simulator-only target alongside the ignored Capacitor project.
# Keep the app's sources, scheme, and unsigned device build untouched.
require 'fileutils'
require 'xcodeproj'

dir = 'ios/App'
path = "#{dir}/Smoke.xcodeproj"
FileUtils.mkdir_p(path)
FileUtils.cp("#{dir}/App.xcodeproj/project.pbxproj", path)
project = Xcodeproj::Project.open(path)
app = project.targets.fetch(0)
abort 'Expected the Swarm app target' unless app.name == 'App' && app.symbol_type == :application

tests = project.new_target(:ui_test_bundle, 'TaskLinks', :ios, '16.4')
# xcodeproj otherwise pins Foundation to the iPhoneOS SDK it knows.
# Swift links it through XCTest for the selected simulator SDK.
tests.frameworks_build_phase.clear
tests.add_dependency(app)
tests.add_file_references([project.main_group.new_file('../../tests/ios-smoke.swift')])
tests.build_configurations.each do |config|
  config.build_settings.merge!(
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'PRODUCT_NAME' => '$(TARGET_NAME)',
    'PRODUCT_BUNDLE_IDENTIFIER' => 'ai.hassanraza.swarmhq.TaskLinks',
    'SWIFT_VERSION' => '5.0',
    'TEST_TARGET_NAME' => app.name
  )
end
project.root_object.attributes['TargetAttributes'][tests.uuid] = { 'TestTargetID' => app.uuid }
project.save

scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, tests, launch_target: true)
scheme.save_as(path, tests.name, true)
